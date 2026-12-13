import { describe, it, expect } from 'vitest';
import { runSimulation } from '../engine/simulation';
import { DEFAULT_MAX_POWER_STEP_PERCENT_PER_MIN } from '../engine/bufferStorage';
import { createDefaultNode } from '../types';
import type { HydraNode, PipeEdgeData, GlobalParams } from '../types';

/**
 * Einfacher Kreis: Erzeuger (integrierte Kreispumpe, variable Leistung) →
 * Heizkörper. `designSupplyTemp` liegt weit unter dem Sollwert, damit der
 * Regelfehler groß ist – die Schrittbegrenzung soll trotzdem greifen.
 */
function makeLoop(overrides: Record<string, unknown> = {}) {
  const gen = createDefaultNode('heat-generator', { x: 0, y: 200 });
  gen.id = 'gen';
  Object.assign(gen.data, {
    mode: 'variable',
    maxPower: 8000,
    minPower: 0,
    targetTemp: 65,
    integralTime: 120,        // kleiner Ti → ohne Begrenzung sofort Volllast
    sensor: { type: 'node-supply', nodeId: 'gen' },
    pumpMode: 'constant',
    pumpConstantFlow: 0.5,
    lockoutPeriods: [],
    defrostEvents: [],
    minFlowM3h: 0,
    ...overrides,
  });

  const rad = createDefaultNode('radiator', { x: 400, y: 0 });
  rad.id = 'rad';
  Object.assign(rad.data, {
    kVs: 0.4, nominalPower: 1500, targetTemp: 20, proportionalBand: 2,
    roomStartTemp: 15, roomHeatCapacity: 500, roomHeatLoss: 5,
  });

  const edges: PipeEdgeData[] = [
    { id: 'e1', source: 'gen', sourceHandle: 'hot-out', target: 'rad', type: 'pipe', data: { innerDiameter: 15, length: 5 } },
  ];
  return { nodes: [gen, rad] as HydraNode[], edges };
}

const params: GlobalParams = {
  outsideTemp: -5, simDuration: 1800, timeStep: 60, valveActuatorTime: 0,
  designSupplyTemp: 30,
  kvsMaxDpRadiator: 10000, kvsMaxFlowRadiator: 0.5, kvsMinSpread: 3,
  externalHeatSources: [],
};

/** Erzeugerleistung je Zeitschritt (Snapshot-Wert). */
function powerSeries(nodes: HydraNode[], edges: PipeEdgeData[]) {
  return runSimulation(nodes, edges, params).result.map(p => p.buffer!.generatorPowerW);
}

describe('Start eines direkt angeschlossenen Erzeugers', () => {
  it('der erste Vorlauf liegt beim Sollwert, nicht beim Quellen-Standardwert 70 °C', () => {
    const { nodes, edges } = makeLoop({ targetTemp: 40 });
    const first = runSimulation(nodes, edges, params).result[0];
    expect(first.supplyTemp).toBeLessThanOrEqual(40 + 1e-6);
  });
});

describe('Schrittbegrenzung des Erzeuger-Reglers (Slew Rate)', () => {
  it('begrenzt die Leistungsänderung je Schritt auf X % der Maximalleistung pro 60 s', () => {
    const { nodes, edges } = makeLoop({ maxPower: 8000, maxPowerStepPercentPerMin: 30 });
    // eine Stunde: der Erzeuger startet auf dem Sollwert und rampt erst mit dem Auskühlen hoch
    const p = runSimulation(nodes, edges, { ...params, simDuration: 3600 }).result.map(x => x.buffer!.generatorPowerW);
    const maxStep = 8000 * 0.30; // W je 60 s (dt = 60 s)

    for (let i = 1; i < p.length; i++) {
      expect(Math.abs(p[i] - p[i - 1])).toBeLessThanOrEqual(maxStep + 1e-6);
    }
    // Die Begrenzung ist auch tatsächlich bestimmend (Rampe am Anschlag) …
    expect(Math.max(...p.map((v, i) => (i ? Math.abs(v - p[i - 1]) : 0)))).toBeCloseTo(maxStep, 6);
    // … und der Erzeuger läuft trotzdem bis zur Maximalleistung hoch
    expect(Math.max(...p)).toBeCloseTo(8000, 6);
  });

  it('ohne Begrenzung (0) springt die Leistung in einem Schritt auf Volllast', () => {
    const { nodes, edges } = makeLoop({ maxPower: 8000, maxPowerStepPercentPerMin: 0 });
    const p = powerSeries(nodes, edges);
    const jumps = p.map((v, i) => (i ? Math.abs(v - p[i - 1]) : 0));
    expect(Math.max(...jumps)).toBeGreaterThan(8000 * 0.30);
  });

  it('ohne Feld in der Projektdatei gilt der Standardwert', () => {
    const { nodes, edges } = makeLoop({ maxPower: 8000, maxPowerStepPercentPerMin: undefined });
    const p = powerSeries(nodes, edges);
    const maxStep = 8000 * (DEFAULT_MAX_POWER_STEP_PERCENT_PER_MIN / 100);
    for (let i = 1; i < p.length; i++) {
      expect(Math.abs(p[i] - p[i - 1])).toBeLessThanOrEqual(maxStep + 1e-6);
    }
  });

  it('skaliert mit dem Zeitschritt (30 s ⇒ halber Schritt)', () => {
    const { nodes, edges } = makeLoop({ maxPower: 8000, maxPowerStepPercentPerMin: 30 });
    const p = runSimulation(nodes, edges, { ...params, timeStep: 30 })
      .result.map(x => x.buffer!.generatorPowerW);
    const maxStep = 8000 * 0.30 * 0.5; // dt/60
    for (let i = 1; i < p.length; i++) {
      expect(Math.abs(p[i] - p[i - 1])).toBeLessThanOrEqual(maxStep + 1e-6);
    }
  });

  it('startet nach einem Abtauvorgang wieder bei 0 und rampt von dort', () => {
    const { nodes, edges } = makeLoop({
      maxPower: 8000, maxPowerStepPercentPerMin: 30,
      defrostEvents: [{
        id: 'd1', startTime: 600, pauseBefore: 60, extractPowerW: 3000,
        extractDuration: 180, pauseAfter: 60, pumpBoostPercent: 0,
      }],
    });
    const r = runSimulation(nodes, edges, { ...params, simDuration: 3600 }).result;
    const maxStep = 8000 * 0.30;

    // Während des Entzugs gilt die Vorgabe (kein Rampenbezug)
    const extract = r.filter(x => x.buffer!.defrostPhase === 'extract');
    expect(extract.length).toBeGreaterThan(0);
    for (const e of extract) expect(e.buffer!.generatorPowerW).toBe(-3000);

    // Nach dem Abtauen: Integral 0 ⇒ Leistung 0 (nicht negativ) und danach nur
    // mit der eingestellten Geschwindigkeit hochfahren
    const pauseAfterIdx = r.findIndex(x => x.buffer!.defrostPhase === 'pause-after');
    const after = r.slice(pauseAfterIdx).map(x => x.buffer!.generatorPowerW);
    expect(after[0]).toBe(0);
    for (let i = 1; i < after.length; i++) {
      expect(after[i]).toBeGreaterThanOrEqual(0);
      expect(Math.abs(after[i] - after[i - 1])).toBeLessThanOrEqual(maxStep + 1e-6);
    }
  });
});
