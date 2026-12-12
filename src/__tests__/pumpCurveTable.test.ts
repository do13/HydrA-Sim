import { describe, it, expect } from 'vitest';
import {
  normalizePumpCurve, pumpCurveHeadPa, pumpCurveZeroFlow, pumpEnvelope,
  intersectPumpEnvelope, PUMP_CURVE_PRESETS,
} from '../engine/pumpCurve';
import { solveHydraulics } from '../engine/hydraulics';
import { createDefaultNode } from '../types';
import type { HydraNode, PipeEdgeData, PumpCurvePoint } from '../types';

const pts = (pairs: [number, number][]): PumpCurvePoint[] =>
  pairs.map(([flowM3h, kPa]) => ({ flowM3h, headPa: kPa * 1000 }));

describe('Pumpenkennlinie aus Wertepaaren', () => {
  const curve = normalizePumpCurve(pts([[1, 60], [0, 80], [2, 20]]))!;

  it('sortiert und interpoliert linear', () => {
    expect(curve.map(p => p.flowM3h)).toEqual([0, 1, 2]);
    expect(pumpCurveHeadPa(curve, 0.5)).toBeCloseTo(70000, 6);
    expect(pumpCurveHeadPa(curve, 1.5)).toBeCloseTo(40000, 6);
  });

  it('verlängert das letzte Segment stetig bis 0', () => {
    expect(pumpCurveZeroFlow(curve)).toBeCloseTo(2.5, 9);
    expect(pumpCurveHeadPa(curve, 2.25)).toBeCloseTo(10000, 6);
    expect(pumpCurveHeadPa(curve, 3)).toBe(0);
  });

  it('verwirft zu wenige / ungültige Punkte und glättet Anstiege', () => {
    expect(normalizePumpCurve(pts([[0, 50]]))).toBeUndefined();
    expect(normalizePumpCurve([{ flowM3h: NaN, headPa: 1 }, { flowM3h: 1, headPa: 1 }])).toBeUndefined();
    const c = normalizePumpCurve(pts([[0, 50], [1, 55], [2, 10]]))!;
    expect(c[1].headPa).toBe(50000); // nicht steigend
  });

  it('findet den Schnittpunkt mit der Anlagenkennlinie', () => {
    const env = pumpEnvelope(undefined, undefined, curve)!;
    const R = 1e10; // Pa/(m³/s)²
    const op = intersectPumpEnvelope(env, R);
    expect(op.pumpPressure).toBeCloseTo(R * op.Q_m3s ** 2, -1);
    expect(op.pumpPressure).toBeCloseTo(env.headPa(op.Q_m3s * 3600), 3);
  });

  it('Panasonic-Vorlage: ~90 kPa beim Nennvolumenstrom 25,8 l/min', () => {
    const p = PUMP_CURVE_PRESETS.find(x => x.id === 'panasonic-aquarea-l-9kw')!;
    const c = normalizePumpCurve(p.points)!;
    expect(pumpCurveHeadPa(c, 25.8 * 0.06) / 1000).toBeGreaterThan(85);
    expect(pumpCurveHeadPa(c, 25.8 * 0.06) / 1000).toBeLessThan(90);
    expect(pumpCurveZeroFlow(c) / 0.06).toBeGreaterThan(40);
    expect(pumpCurveZeroFlow(c) / 0.06).toBeLessThan(43);
  });
});

describe('Kennlinie im Netz', () => {
  const net = (genPatch: Record<string, unknown>, kVs: number) => {
    const gen = createDefaultNode('heat-generator', { x: 0, y: 0 });
    gen.id = 'gen';
    Object.assign(gen.data, genPatch);
    const rad = createDefaultNode('radiator', { x: 200, y: 0 });
    rad.id = 'rad';
    Object.assign(rad.data, { kVs, valveType: undefined });
    const edges = [{ id: 'e1', source: 'gen', target: 'rad', type: 'pipe', data: { innerDiameter: 20, length: 5 } }] as unknown as PipeEdgeData[];
    return solveHydraulics([gen, rad] as HydraNode[], edges, new Map([['rad', 20]]), { supplyTemp: 35 });
  };
  const panasonic = PUMP_CURVE_PRESETS[0].points;

  it('Volumenstrom-Vorgabe wird durch die Kennlinie gedeckelt, wenn die Förderhöhe nicht reicht', () => {
    const base = { pumpMode: 'constant', pumpConstantFlow: 1.55, pumpApplyCurveLimit: true, pumpCurvePoints: panasonic };
    const easy = net(base, 5);    // geringer Widerstand: Vorgabe erreichbar
    const hard = net(base, 0.8);  // hoher Widerstand: Pumpe schafft 1,55 m³/h nicht
    expect(easy.totalFlowM3h).toBeCloseTo(1.55, 6);
    expect(hard.totalFlowM3h).toBeLessThan(1.55);
    const c = normalizePumpCurve(panasonic)!;
    expect(hard.pumpPressurePa).toBeCloseTo(pumpCurveHeadPa(c, hard.totalFlowM3h), 0);
  });

  it('ohne Begrenzung bleibt die Vorgabe erzwungen (bisheriges Verhalten)', () => {
    const r = net({ pumpMode: 'constant', pumpConstantFlow: 1.55, pumpApplyCurveLimit: false, pumpCurvePoints: panasonic }, 0.8);
    expect(r.totalFlowM3h).toBeCloseTo(1.55, 6);
  });

  it('Pumpenknoten im Kennlinienbetrieb nutzt die Wertepaare', () => {
    const src = { id: 'src', type: 'source', position: { x: 0, y: 0 }, data: { label: 'Q', supplyTemp: 35 } };
    const pump = { id: 'p', type: 'pump', position: { x: 0, y: 0 },
      data: { label: 'P', mode: 'efficiency-curve', constantPressure: 0, constantFlow: 1, maxHead: 1, maxPower: 1, curvePoints: panasonic } };
    const rad = createDefaultNode('radiator', { x: 0, y: 0 });
    rad.id = 'rad';
    Object.assign(rad.data, { kVs: 1, valveType: undefined });
    const edges = [
      { id: 'a', source: 'src', target: 'p', type: 'pipe', data: { innerDiameter: 25, length: 1 } },
      { id: 'b', source: 'p', target: 'rad', type: 'pipe', data: { innerDiameter: 20, length: 5 } },
    ] as unknown as PipeEdgeData[];
    const r = solveHydraulics([src, pump, rad] as HydraNode[], edges, new Map([['rad', 20]]), { supplyTemp: 35 });
    const c = normalizePumpCurve(panasonic)!;
    expect(r.pumpPressurePa).toBeGreaterThan(30000); // nicht die 1-m-Näherung
    expect(r.pumpPressurePa).toBeCloseTo(pumpCurveHeadPa(c, r.totalFlowM3h), 0);
  });
});
