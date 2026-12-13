import { describe, it, expect } from 'vitest';
import { summarizeSimulation, simulationInputKey, simulationSeries, niceTicks } from '../engine/simulationSummary';
import { runSimulation, type SimDataPoint, type SimulationResult } from '../engine/simulation';
import { createDefaultNode } from '../types';
import type { HydraNode, PipeEdgeData, GlobalParams, RadiatorData } from '../types';

const params: GlobalParams = {
  outsideTemp: -5, simDuration: 3600, timeStep: 60, valveActuatorTime: 0,
  designSupplyTemp: 50,
  kvsMaxDpRadiator: 10000, kvsMaxFlowRadiator: 0.5, kvsMinSpread: 3,
  externalHeatSources: [],
};

function radiator(id: string, over: Partial<RadiatorData> = {}): HydraNode {
  const n = createDefaultNode('radiator', { x: 400, y: 0 });
  n.id = id;
  Object.assign(n.data, {
    label: id, kVs: 0.4, nominalPower: 1500, targetTemp: 20, proportionalBand: 2,
    roomStartTemp: 15, roomHeatCapacity: 500, roomHeatLoss: 40, ...over,
  });
  return n;
}

/** Künstlicher Lauf: 0…4 Schritte à 60 s, nur die Felder, die die Auswertung liest. */
function point(time: number, p: {
  temps: Record<string, number>; heat: Record<string, number>; on: boolean; power: number; vl: number;
  mixFlow?: number; mixVl?: number;
}): SimDataPoint {
  return {
    time,
    radiators: Object.keys(p.temps).map(id => ({
      nodeId: id, label: id, roomTemp: p.temps[id], heatW: p.heat[id], roomHeatW: p.heat[id],
      flowM3h: 0.05, valvePos: 0.5, returnTemp: 30, availablePressurePa: 0, supplyTemp: p.vl,
    })),
    mixers: p.mixFlow == null ? undefined : [{
      nodeId: 'mix', label: 'FBH', supplyTemp: p.mixVl!, targetTemp: 30, returnTemp: 25, primarySupplyTemp: p.vl,
      primaryFlowM3h: 0, secondaryFlowM3h: p.mixFlow, valvePos: 0.5, heatW: p.mixFlow > 0 ? 1000 : 0, pumpPressurePa: 0,
    }],
    bypasses: [], totalFlowM3h: 0.1, supplyTemp: p.vl, returnTemp: 30,
    hydraulic: { edgeFlows: {}, edgePressureDrops: {}, nodePressures: {}, nodeReturnTemps: {}, pumpPressurePa: 0 },
    buffer: {
      layerTemps: [], topTemp: 0, bottomTemp: 0, generatorPowerW: p.power, generatorPowerPercent: 0,
      primaryFlowM3h: 0.1, generatorOn: p.on, sensorTemp: p.vl, lockoutActive: false,
      generatorSupplyTemp: p.vl, generatorReturnTemp: 30,
    },
    vlrlTemps: { vlTemp: p.vl, rlTemp: 30 },
  };
}

describe('summarizeSimulation', () => {
  const gen = createDefaultNode('heat-generator', { x: 0, y: 0 });
  gen.id = 'gen';
  const nodes = [gen, radiator('a', { room: 'Wohnen' }), radiator('b', { room: 'Wohnen' }), radiator('c')];

  // Zeit 0…240 s; Auswertung ab 120 s ⇒ Schritte bei 180 s und 240 s
  const result: SimulationResult = [
    point(0,   { temps: { a: 15, b: 15, c: 15 }, heat: { a: 0, b: 0, c: 0 },      on: false, power: 0,    vl: 70, mixFlow: 0.3, mixVl: 30 }),
    point(60,  { temps: { a: 16, b: 16, c: 16 }, heat: { a: 900, b: 900, c: 9 },  on: true,  power: 6000, vl: 60, mixFlow: 0.3, mixVl: 30 }),
    point(120, { temps: { a: 18, b: 18, c: 17 }, heat: { a: 800, b: 800, c: 9 },  on: false, power: 0,    vl: 45, mixFlow: 0.3, mixVl: 30 }),
    point(180, { temps: { a: 19, b: 19, c: 18 }, heat: { a: 300, b: 100, c: 200 }, on: true, power: 3000, vl: 40, mixFlow: 0,   mixVl: 20 }),
    point(240, { temps: { a: 21, b: 21, c: 20 }, heat: { a: 500, b: 300, c: 400 }, on: true, power: 5000, vl: 44, mixFlow: 0.3, mixVl: 31 }),
  ];
  const s = summarizeSimulation(result, nodes, params);

  it('mittelt nur über die zweite Hälfte des Laufs', () => {
    expect(s.durationH).toBeCloseTo(240 / 3600, 9);
    expect(s.windowStartS).toBe(120);
    expect(s.generator!.supplyTemp).toEqual({ avg: 42, min: 40, max: 44 });
    expect(s.generator!.powerW.avg).toBe(4000);
    expect(s.generator!.onFraction).toBe(1);
  });

  it('Energie und Einschaltvorgänge gelten für den ganzen Lauf', () => {
    expect(s.generator!.generatedWh).toBeCloseTo((6000 + 3000 + 5000) * 60 / 3600, 9);
    expect(s.generator!.starts).toBe(2);
  });

  it('fasst Heizflächen eines Raums zusammen', () => {
    expect(s.rooms.map(r => r.name)).toEqual(['Wohnen', 'c']);
    const wohnen = s.rooms[0];
    expect(wohnen.emitters).toBe(2);
    expect(wohnen.avgHeatW).toBe(600);          // (400 + 800) / 2
    expect(wohnen.temp).toEqual({ avg: 20, min: 19, max: 21 });
    expect(wohnen.endTemp).toBe(21);
    expect(wohnen.heatLoadW).toBe(40 * 25);     // Wärmeverlust × (20 − (−5))
    expect(s.rooms[1].avgHeatW).toBe(300);
  });

  it('Mischer-Vorlauf nur, solange der Kreis durchströmt wird', () => {
    expect(s.mixers[0].supplyTemp).toEqual({ avg: 31, min: 31, max: 31 });
    expect(s.mixers[0].avgSecondaryFlowLh).toBeCloseTo(150, 9);
  });

  it('stimmt mit der Energiebilanz einer echten Simulation überein', () => {
    const g = createDefaultNode('heat-generator', { x: 0, y: 200 });
    g.id = 'gen';
    Object.assign(g.data, {
      mode: 'variable', maxPower: 3000, minPower: 0, targetTemp: 50, integralTime: 600,
      sensor: { type: 'node-supply', nodeId: 'gen' }, pumpMode: 'constant', pumpConstantFlow: 0.3,
      lockoutPeriods: [], defrostEvents: [], minFlowM3h: 0,
    });
    const net = [g, radiator('rad')];
    const edges: PipeEdgeData[] = [
      { id: 'e1', source: 'gen', sourceHandle: 'hot-out', target: 'rad', type: 'pipe', data: { innerDiameter: 15, length: 5 } },
    ];
    const sim = runSimulation(net, edges, params);
    const sum = summarizeSimulation(sim.result, net, params);
    expect(sum.generator!.generatedWh).toBeCloseTo(sim.balance!.generatorHeatWh, 6);
    expect(sum.rooms).toHaveLength(1);
    const t = sum.rooms[0].temp;
    // Der letzte Schritt liegt im Auswertezeitraum
    expect(sum.rooms[0].endTemp).toBeGreaterThanOrEqual(t.min);
    expect(sum.rooms[0].endTemp).toBeLessThanOrEqual(t.max);
    expect(t.avg).toBeGreaterThanOrEqual(t.min);
    expect(t.avg).toBeLessThanOrEqual(t.max);
  });
});

describe('simulationInputKey', () => {
  const nodes = [radiator('a')];
  const edges: PipeEdgeData[] = [];
  const key = simulationInputKey(nodes, edges, params);

  it('bleibt gleich beim Verschieben, Auswählen und bei den Kopfdaten des Berichts', () => {
    const moved = nodes.map(n => ({ ...n, position: { x: 999, y: 1 }, selected: true }));
    expect(simulationInputKey(moved, edges, { ...params, reportMeta: { notes: 'x', includeSimulation: false } })).toBe(key);
  });

  it('ändert sich mit den Daten des Netzes und den Parametern', () => {
    const changed = nodes.map(n => ({ ...n, data: { ...n.data, targetTemp: 22 } })) as HydraNode[];
    expect(simulationInputKey(changed, edges, params)).not.toBe(key);
    expect(simulationInputKey(nodes, edges, { ...params, outsideTemp: -12 })).not.toBe(key);
  });
});

describe('simulationSeries', () => {
  it('Mischer-Vorlauf hat Lücken, solange der Kreis nicht durchströmt wird', () => {
    const r: SimulationResult = [
      point(0,   { temps: { a: 20 }, heat: { a: 0 }, on: true, power: 2000, vl: 40, mixFlow: 0.3, mixVl: 30 }),
      point(60,  { temps: { a: 20 }, heat: { a: 0 }, on: true, power: 3000, vl: 41, mixFlow: 0,   mixVl: 22 }),
      point(120, { temps: { a: 20 }, heat: { a: 0 }, on: true, power: 4000, vl: 42, mixFlow: 0.3, mixVl: 31 }),
    ];
    const s = simulationSeries(r);
    expect(s.hours).toEqual([0, 60 / 3600, 120 / 3600]);
    expect(s.atGenerator).toBe(true);
    expect(s.supply).toEqual([40, 41, 42]);
    expect(s.powerKW).toEqual([2, 3, 4]);
    expect(s.mixers[0].supply).toEqual([30, null, 31]);
  });
});

describe('niceTicks', () => {
  it('teilt in runde Schritte und schließt den Bereich ein', () => {
    expect(niceTicks(0, 24, 7)).toEqual({ lo: 0, hi: 25, step: 5, ticks: [0, 5, 10, 15, 20, 25] });
    const t = niceTicks(28.3, 42.1, 6);
    expect(t.step).toBe(5);
    expect(t.ticks).toEqual([25, 30, 35, 40, 45]);
    expect(niceTicks(-1.3, 2.4, 8).ticks).toEqual([-2, -1, 0, 1, 2, 3]);
    expect(niceTicks(-0.4, 0.9, 6).ticks).toEqual([-0.5, 0, 0.5, 1]);
  });

  it('kommt mit einem konstanten Wert zurecht', () => {
    const t = niceTicks(37, 37, 5);
    expect(t.lo).toBeLessThan(37);
    expect(t.hi).toBeGreaterThan(37);
  });
});
