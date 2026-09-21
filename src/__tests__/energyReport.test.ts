import { describe, it, expect } from 'vitest';
import { computeEnergyReport, TARGET_TOLERANCE_K } from '../components/EnergyReport';
import { runSimulation } from '../engine/simulation';
import { createDefaultNode } from '../types';
import type { HydraNode, PipeEdgeData, GlobalParams } from '../types';

/**
 * Prüfnetz: Erzeuger (eigene Kreispumpe) → Heizkörper, Rücklauf implizit.
 * Mit `maxPower` lässt sich steuern, ob der Raum den Sollwert erreicht.
 */
function makeNet(opts: { maxPower?: number } = {}) {
  const gen = createDefaultNode('heat-generator', { x: 0, y: 200 });
  gen.id = 'gen';
  Object.assign(gen.data, {
    mode: 'constant',
    maxPower: opts.maxPower ?? 3000,
    minPower: 0,
    pumpMode: 'constant-pressure',
    pumpConstantPressure: 8000,
    lockoutPeriods: [],
  });
  const rad = createDefaultNode('radiator', { x: 400, y: 0 });
  rad.id = 'rad';
  Object.assign(rad.data, {
    label: 'HK Test', kVs: 0.4, nominalPower: 1500, targetTemp: 20, proportionalBand: 2,
    roomStartTemp: 15, roomHeatCapacity: 50, roomHeatLoss: 10,
  });
  const edges: PipeEdgeData[] = [
    { id: 'e1', source: 'gen', sourceHandle: 'hot-out', target: 'rad', type: 'pipe', data: { innerDiameter: 15, length: 5 } },
  ];
  return { nodes: [gen, rad] as HydraNode[], edges };
}

const params: GlobalParams = {
  outsideTemp: -5, simDuration: 7200, timeStep: 60, valveActuatorTime: 0,
  designSupplyTemp: 70,
  kvsMaxDpRadiator: 10000, kvsMaxFlowRadiator: 0.5, kvsMinSpread: 3,
  externalHeatSources: [],
};

describe('Ergebnisauswertung: Sollwert erreicht?', () => {
  it('meldet den ersten Zeitpunkt im Toleranzband (und keinen früheren)', () => {
    const { nodes, edges } = makeNet({ maxPower: 3000 });
    const { result } = runSimulation(nodes, edges, params);
    const report = computeEnergyReport(result, nodes, params);
    const row = report.radiators[0];

    expect(row.targetTempC).toBe(20);
    expect(row.targetReachedMin).not.toBeNull();

    // Unabhängig aus den Rohdaten nachrechnen
    const target = 20;
    const idx = result.findIndex(p => Math.abs(p.radiators[0].roomTemp - target) <= TARGET_TOLERANCE_K);
    expect(idx).toBeGreaterThan(0);
    expect(row.targetReachedMin!).toBeCloseTo(result[idx].time / 60, 9);
    // Vorher war der Raum außerhalb des Bands
    for (let i = 0; i < idx; i++) {
      expect(Math.abs(result[i].radiators[0].roomTemp - target)).toBeGreaterThan(TARGET_TOLERANCE_K);
    }
    // Die Abweichung am Ende ist der Abstand zur Zieltemperatur im letzten Schritt
    // (hier überfährt der Raum das Band und liegt am Ende darüber).
    const lastRoom = result[result.length - 1].radiators[0].roomTemp;
    expect(row.endDeviationK).toBeCloseTo(lastRoom - target, 9);
    expect(row.endDeviationK).toBeGreaterThan(TARGET_TOLERANCE_K);
  });

  it('meldet „nie erreicht" mit der Abweichung am Simulationsende', () => {
    const { nodes, edges } = makeNet({ maxPower: 100 });
    const { result, error } = runSimulation(nodes, edges, params);
    expect(error).toBeUndefined();
    const report = computeEnergyReport(result, nodes, params);
    const row = report.radiators[0];

    expect(row.targetReachedMin).toBeNull();
    const lastRoom = result[result.length - 1].radiators[0].roomTemp;
    expect(row.endDeviationK).toBeCloseTo(lastRoom - 20, 9);
    expect(row.endDeviationK).toBeLessThan(-TARGET_TOLERANCE_K);
  });

  it('Raum startet bereits im Toleranzband → Zeitpunkt 0', () => {
    const { nodes, edges } = makeNet({ maxPower: 3000 });
    (nodes[1].data as { roomStartTemp: number }).roomStartTemp = 20.2;
    const { result } = runSimulation(nodes, edges, params);
    const row = computeEnergyReport(result, nodes, params).radiators[0];
    expect(row.targetReachedMin).toBe(0);
  });
});
