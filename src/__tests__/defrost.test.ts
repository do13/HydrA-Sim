import { describe, it, expect } from 'vitest';
import { runSimulation } from '../engine/simulation';
import { getDefrostState } from '../engine/bufferStorage';
import { createDefaultNode, createDefrostEvent } from '../types';
import type { HydraNode, PipeEdgeData, GlobalParams, DefrostEvent } from '../types';

/**
 * Einfacher Kreis: Erzeuger (integrierte Kreispumpe) → Heizkörper → implizit zurück.
 *
 * `roomStartTemp` steuert das Thermostatventil: liegt der Raum deutlich über dem
 * Sollwert, ist das Ventil geschlossen und der Kreisvolumenstrom geht gegen 0.
 */
function makeLoop(opts: {
  roomStartTemp?: number;
  minFlowM3h?: number;
  defrostEvents?: DefrostEvent[];
  pumpConstantPressure?: number;
  genMode?: 'constant' | 'variable';
} = {}) {
  const o = {
    roomStartTemp: 15, minFlowM3h: 0, defrostEvents: [] as DefrostEvent[],
    pumpConstantPressure: 8000, genMode: 'constant' as const, ...opts,
  };

  const gen = createDefaultNode('heat-generator', { x: 0, y: 200 });
  gen.id = 'gen';
  Object.assign(gen.data, {
    mode: o.genMode,
    maxPower: 4000,
    minPower: 0,
    pumpMode: 'constant-pressure',
    pumpConstantPressure: o.pumpConstantPressure,
    pumpMaxHead: 3,
    pumpMaxPower: 200,
    pumpMaxFlow: 1,
    pumpMinFlow: 0.3,
    pumpConstantFlow: 0.5,
    lockoutPeriods: [],
    minFlowM3h: o.minFlowM3h,
    defrostEvents: o.defrostEvents,
  });

  const rad = createDefaultNode('radiator', { x: 400, y: 0 });
  rad.id = 'rad';
  Object.assign(rad.data, {
    kVs: 0.4, nominalPower: 1500, targetTemp: 20, proportionalBand: 2,
    roomStartTemp: o.roomStartTemp, roomHeatCapacity: 500, roomHeatLoss: 5,
  });

  const edges: PipeEdgeData[] = [
    { id: 'e1', source: 'gen', sourceHandle: 'hot-out', target: 'rad', type: 'pipe', data: { innerDiameter: 15, length: 5 } },
  ];

  return { nodes: [gen, rad] as HydraNode[], edges };
}

const params: GlobalParams = {
  outsideTemp: -5, simDuration: 3600, timeStep: 60, valveActuatorTime: 0,
  designSupplyTemp: 70,
  kvsMaxDpRadiator: 10000, kvsMaxFlowRadiator: 0.5, kvsMinSpread: 3,
  externalHeatSources: [],
};

// ── Abtauphasen (reine Funktion) ──────────────────────────────────────────────

describe('Standardwerte des Wärmeerzeugers', () => {
  it('Sensor startet auf der eigenen Knoten-Vorlauftemperatur', () => {
    const gen = createDefaultNode('heat-generator', { x: 0, y: 0 });
    const d = gen.data as { sensor?: unknown; minFlowM3h?: number; defrostEvents?: unknown[] };
    expect(d.sensor).toEqual({ type: 'node-supply', nodeId: gen.id });
    expect(d.minFlowM3h).toBe(0.05);
    expect(d.defrostEvents).toEqual([]);
  });
});

describe('getDefrostState', () => {
  const ev: DefrostEvent = {
    id: 'd1', startTime: 600, pauseBefore: 300, extractPowerW: 3000,
    extractDuration: 600, pauseAfter: 300, pumpBoostPercent: 25,
  };

  it('erkennt die drei Phasen mit ihren Grenzen', () => {
    expect(getDefrostState([ev], 0).active).toBe(false);
    expect(getDefrostState([ev], 599).active).toBe(false);

    expect(getDefrostState([ev], 600).phase).toBe('pause-before');
    expect(getDefrostState([ev], 899).phase).toBe('pause-before');

    const extract = getDefrostState([ev], 900);
    expect(extract.phase).toBe('extract');
    expect(extract.powerW).toBe(-3000);
    expect(extract.pumpBoostPercent).toBe(25);
    expect(getDefrostState([ev], 1499).phase).toBe('extract');

    const after = getDefrostState([ev], 1500);
    expect(after.phase).toBe('pause-after');
    expect(after.powerW).toBe(0);
    expect(after.pumpBoostPercent).toBe(0);

    expect(getDefrostState([ev], 1800).active).toBe(false);
  });

  it('ohne Vorgänge und ohne Vorgabe keine Wirkung', () => {
    expect(getDefrostState([], 900).active).toBe(false);
    expect(getDefrostState(undefined, 900).active).toBe(false);
  });

  it('nimmt bei Überlappung den ersten passenden Vorgang', () => {
    const second: DefrostEvent = { ...ev, id: 'd2', startTime: 1200 };
    expect(getDefrostState([ev, second], 1300).eventId).toBe('d1');
    expect(getDefrostState([ev, second], 4000).active).toBe(false);
  });

  it('createDefrostEvent liefert sinnvolle Voreinstellungen', () => {
    const d = createDefrostEvent(3600);
    expect(d.startTime).toBe(3600);
    expect(d.extractDuration).toBeGreaterThan(0);
    expect(d.id).toMatch(/^defrost-/);
  });
});

// ── Mindestvolumenstrom ───────────────────────────────────────────────────────

describe('Mindestvolumenstrom des Wärmeerzeugers', () => {
  it('ohne Grenze läuft der Temperaturhub bei geschlossenem Kreis davon (Ausgangsfehler)', () => {
    const { nodes, edges } = makeLoop({ roomStartTemp: 25, minFlowM3h: 0 });
    const { result } = runSimulation(nodes, edges, params);
    const maxSupply = Math.max(...result.map(p => p.buffer?.generatorSupplyTemp ?? 0));
    // Dokumentiert den Fehler: P/(ṁ·cp) mit ṁ→0 ergibt hunderte Kelvin.
    expect(maxSupply).toBeGreaterThan(200);
  });

  it('unter der Grenze geht die Leistung auf 0 und der Vorlauf bleibt plausibel', () => {
    const { nodes, edges } = makeLoop({ roomStartTemp: 25, minFlowM3h: 0.05 });
    const { result } = runSimulation(nodes, edges, params);

    for (const p of result) {
      const b = p.buffer!;
      expect(b.generatorPowerW).toBe(0);
      expect(b.generatorOn).toBe(false);
      // Ohne Leistung kein Temperaturhub – der Vorlauf folgt dem Rücklauf exakt.
      expect(b.generatorSupplyTemp).toBeCloseTo(b.generatorReturnTemp!, 9);
      expect(b.generatorSupplyTemp).toBeLessThan(100);
    }
  });

  it('bei ausreichendem Durchfluss arbeitet der Erzeuger normal', () => {
    const { nodes, edges } = makeLoop({ roomStartTemp: 15, minFlowM3h: 0.05 });
    const { result } = runSimulation(nodes, edges, params);
    const vl = result[1].buffer?.generatorSupplyTemp ?? 0;
    const rl = result[1].buffer?.generatorReturnTemp ?? 0;
    expect(result[1].buffer?.generatorPowerW).toBe(4000);
    expect(vl).toBeGreaterThan(rl);
  });
});

// ── Abtauvorgang in der Simulation ────────────────────────────────────────────

describe('Abtauvorgang in der Simulation', () => {
  const defrost: DefrostEvent = {
    id: 'd1', startTime: 600, pauseBefore: 300, extractPowerW: 3000,
    extractDuration: 600, pauseAfter: 300, pumpBoostPercent: 20,
  };

  it('Pausen ohne Leistung, Entzug kühlt das Umlaufwasser (VL < RL)', () => {
    const { nodes, edges } = makeLoop({ roomStartTemp: 15, defrostEvents: [defrost] });
    const { result } = runSimulation(nodes, edges, params);
    const at = (sec: number) => result.find(p => p.time === sec)!;

    // Vor dem Vorgang: Volllast (Schritt 0 zeigt noch den Anfangszustand)
    expect(at(60).buffer?.generatorPowerW).toBe(4000);

    // Pause vorher: Pumpe läuft (Druck bleibt), Leistung 0, kein Hub
    const pauseBefore = at(600).buffer!;
    expect(pauseBefore.defrostPhase).toBe('pause-before');
    expect(pauseBefore.defrostActive).toBe(true);
    expect(pauseBefore.generatorPowerW).toBe(0);
    expect(pauseBefore.generatorSupplyTemp).toBeCloseTo(pauseBefore.generatorReturnTemp!, 9);

    // Entzug: negative Leistung → VL kälter als RL
    const extract = at(900).buffer!;
    expect(extract.defrostPhase).toBe('extract');
    expect(extract.generatorPowerW).toBe(-3000);
    expect(extract.generatorSupplyTemp).toBeLessThan(extract.generatorReturnTemp!);
    expect(extract.generatorPowerPercent).toBeLessThan(0);

    // Pause nachher
    expect(at(1500).buffer?.defrostPhase).toBe('pause-after');
    expect(at(1500).buffer?.generatorPowerW).toBe(0);

    // Danach wieder normale Regelung
    expect(at(1800).buffer?.defrostActive).toBe(false);
    expect(at(1860).buffer?.generatorPowerW).toBe(4000);
  });

  it('hebt den Pumpen-Sollwert nur während des Entzugs an', () => {
    const { nodes, edges } = makeLoop({ roomStartTemp: 15, defrostEvents: [defrost] });
    const { result } = runSimulation(nodes, edges, params);
    const at = (sec: number) => result.find(p => p.time === sec)!;

    // 8000 Pa · 1.20 = 9600 Pa während des Entzugs
    expect(at(900).hydraulic.pumpPressurePa).toBeCloseTo(9600, 6);
    expect(at(600).hydraulic.pumpPressurePa).toBeCloseTo(8000, 6);
    expect(at(1500).hydraulic.pumpPressurePa).toBeCloseTo(8000, 6);
    expect(at(1800).hydraulic.pumpPressurePa).toBeCloseTo(8000, 6);
  });

  it('schreibt die entzogene Wärme in die Energiebilanz', () => {
    const { nodes, edges } = makeLoop({ roomStartTemp: 15, defrostEvents: [defrost] });
    const { balance } = runSimulation(nodes, edges, params);
    // 10 Schritte × 60 s × 3000 W = 500 Wh
    expect(balance!.defrostExtractWh).toBeCloseTo(500, 6);
    // Der Entzug steckt als negative Leistung in der Erzeugerwärme
    expect(balance!.generatorHeatWh).toBeLessThan(4000 * 1);
  });

  it('ohne Abtauvorgänge bleibt die Bilanz bei 0', () => {
    const { nodes, edges } = makeLoop({ roomStartTemp: 15 });
    const { balance } = runSimulation(nodes, edges, params);
    expect(balance!.defrostExtractWh).toBe(0);
    expect(balance!.generatorHeatWh).toBeGreaterThan(0);
  });

  it('der Regler startet nach dem Abtauen wieder mit Integral 0', () => {
    const { nodes, edges } = makeLoop({
      roomStartTemp: 15, genMode: 'variable', defrostEvents: [defrost],
    });
    const { result } = runSimulation(nodes, edges, params);
    const at = (sec: number) => result.find(p => p.time === sec)!;

    // Vorgang endet bei 1800 s; der erste Schritt danach startet mit Leistung 0
    expect(at(1860).buffer?.defrostActive).toBe(false);
    expect(at(1860).buffer?.generatorPowerW).toBe(0);
    // … und läuft dann wieder an
    expect(at(1920).buffer?.generatorPowerW).toBeGreaterThan(0);
  });
});
