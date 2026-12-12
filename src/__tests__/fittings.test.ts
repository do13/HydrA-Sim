/**
 * Rücklaufverschraubungen und Strangregulierventile: Kennlinien aus den
 * Datenblättern, Widerstand im Netz und Auslegung beim Abgleich.
 */
import { describe, it, expect } from 'vitest';
import {
  FITTINGS, getFitting, fittingKv, designFittingSetting, fittingMaxSetting, formatFittingSetting, fittingsOfKind,
} from '../utils/fittings';
import { designValvePresets } from '../engine/valveDesign';
import { solveHydraulics } from '../engine/hydraulics';
import { createDefaultNode, type HydraNode, type PipeEdgeData, type GlobalParams, type SourceData, type RadiatorData, type PipeData } from '../types';

describe('Armaturen-Kennlinien', () => {
  it('Tabellenwerte aus den Datenblättern', () => {
    expect(fittingKv(getFitting('HeimeierRegulux')!, 1)).toBeCloseTo(0.30, 9);
    expect(fittingKv(getFitting('HeimeierRegulux')!, 4)).toBeCloseTo(1.31, 9);
    expect(fittingKv(getFitting('DanfossRLVDN15')!, 2)).toBeCloseTo(1.3, 9);
    expect(fittingKv(getFitting('HeimeierRegutecDN15')!, 1.5)).toBeCloseTo(0.92, 9);
    expect(fittingKv(getFitting('IMISTADDN15')!, 2)).toBeCloseTo(0.618, 9);
    expect(fittingKv(getFitting('OventropVTRDN20')!, 3)).toBeCloseTo(1.60, 9);
  });

  it('alle Kennlinien steigen monoton, Einstellungen aufsteigend', () => {
    for (const f of FITTINGS) {
      expect(f.settings.length).toBe(f.kv.length);
      for (let i = 1; i < f.kv.length; i++) {
        expect(f.settings[i]).toBeGreaterThan(f.settings[i - 1]);
        expect(f.kv[i]).toBeGreaterThan(f.kv[i - 1]);
      }
    }
    expect(fittingsOfKind('lockshield').length).toBeGreaterThan(0);
    expect(fittingsOfKind('balancing').length).toBeGreaterThan(0);
  });

  it('linear zwischen den Punkten, außerhalb begrenzt', () => {
    const f = getFitting('HeimeierRegulux')!;
    expect(fittingKv(f, 1.5)).toBeCloseTo((0.30 + 0.65) / 2, 9);
    expect(fittingKv(f, -1)).toBeCloseTo(0.09, 9);
    expect(fittingKv(f, 9)).toBeCloseTo(1.31, 9);
  });

  it('Auslegung: kleinste Einstellung im Raster, die den kV-Bedarf deckt', () => {
    const f = getFitting('HeimeierRegulux')!;
    expect(designFittingSetting(f, 0.30)).toBe(1);
    const s = designFittingSetting(f, 0.31);
    expect(s).toBe(1.25);
    expect(fittingKv(f, s)).toBeGreaterThanOrEqual(0.31);
    expect(fittingKv(f, s - f.step)).toBeLessThan(0.31);
    expect(designFittingSetting(f, 5)).toBe(4);
    expect(designFittingSetting(f, 0.01)).toBe(0);
    expect(formatFittingSetting(1.25)).toBe('1,25 U');
    expect(formatFittingSetting(2)).toBe('2 U');
    expect(formatFittingSetting(2.5)).toBe('2,5 U');
  });
});

const GP: GlobalParams = {
  outsideTemp: -5, simDuration: 3600, timeStep: 60, valveActuatorTime: 0,
  designSupplyTemp: 55, kvsMaxDpRadiator: 30000, kvsMaxFlowRadiator: 0.5,
  kvsMinSpread: 3, kvsDesignDeviationK: 2, externalHeatSources: [],
};

/**
 * Pumpe → Verteiler T0 → (a) Strang mit Ventil → T1 → HK a1, a2 (nah, kurz);
 *                       (b) langer Strang → HK b1.
 * Thermostatventile ohne Voreinstellung (Heimeier Standard).
 */
function strandNetwork(opts: { lockshield?: string; balancing?: string } = {}) {
  const src = createDefaultNode('source', { x: 0, y: 0 }); src.id = 'src';
  (src.data as SourceData).supplyTemp = 55;
  const pump = createDefaultNode('pump', { x: 1, y: 0 }); pump.id = 'pump';
  Object.assign(pump.data, { mode: 'constant-pressure', constantPressure: 10000, applyCurveLimit: false });
  const t0 = createDefaultNode('tee', { x: 2, y: 0 }); t0.id = 't0';
  const t1 = createDefaultNode('tee', { x: 3, y: 0 }); t1.id = 't1';
  const rad = (id: string, loss: number) => {
    const r = createDefaultNode('radiator', { x: 4, y: 0 }); r.id = id;
    Object.assign(r.data, {
      label: id, nominalPower: 2500, kVs: 0.4, targetTemp: 20, roomStartTemp: 18,
      roomHeatCapacity: 200, roomHeatLoss: loss, valveType: 'HeimeierStandard', valvePreset: 1,
      ...(opts.lockshield ? { lockshield: { type: opts.lockshield } } : {}),
    });
    return r;
  };
  const nodes: HydraNode[] = [src, pump, t0, t1, rad('a1', 45), rad('a2', 25), rad('b1', 45)];
  const pipe = (id: string, s: string, t: string, length: number, extra: Partial<PipeData> = {}) =>
    ({ id, source: s, target: t, type: 'pipe', data: { innerDiameter: 16, length, ...extra } }) as PipeEdgeData;
  const edges: PipeEdgeData[] = [
    pipe('e1', 'src', 'pump', 1),
    pipe('e2', 'pump', 't0', 2),
    pipe('ea', 't0', 't1', 2, opts.balancing ? { balancingValve: { type: opts.balancing } } : {}),
    pipe('ea1', 't1', 'a1', 2),
    pipe('ea2', 't1', 'a2', 2),
    pipe('eb', 't0', 'b1', 25),
  ];
  return { nodes, edges };
}

const temps = (nodes: HydraNode[]) => new Map(nodes.filter(n => n.type === 'radiator').map(n => [n.id, (n.data as RadiatorData).roomStartTemp]));

describe('Strangregulierventil im Netz', () => {
  it('drosselt den Strang: weniger Volumenstrom, Druckverlust am Rohr enthält das Ventil', () => {
    const open = strandNetwork();
    const withValve = strandNetwork({ balancing: 'IMISTADDN15' });
    (withValve.edges.find(e => e.id === 'ea')!.data as PipeData).balancingValve!.setting = 1;
    const h0 = solveHydraulics(open.nodes, open.edges, temps(open.nodes), { supplyTemp: 55 });
    const h1 = solveHydraulics(withValve.nodes, withValve.edges, temps(withValve.nodes), { supplyTemp: 55 });
    const q0 = h0.edgeFlows.get('ea')!, q1 = h1.edgeFlows.get('ea')!;
    expect(q1).toBeLessThan(q0 * 0.8);
    // Δp am Rohr ≥ Ventilanteil 1 bar · (Q/kV)²
    const kv = fittingKv(getFitting('IMISTADDN15')!, 1);
    expect(h1.edgePressureDrops.get('ea')!).toBeGreaterThanOrEqual(1e5 * (q1 / kv) ** 2 * 0.999);
    // Der andere Strang bekommt mehr
    expect(h1.edgeFlows.get('eb')!).toBeGreaterThan(h0.edgeFlows.get('eb')!);
    expect(h1.edgeLeaves?.get('ea')?.sort()).toEqual(['a1', 'a2']);
  });

  it('Abgleich stellt das Strangventil auf die Summe der Auslegungsvolumenströme ein', () => {
    const { nodes, edges } = strandNetwork({ balancing: 'IMISTADDN15' });
    const { results, balancing, converged, error } = designValvePresets(nodes, edges, GP);
    expect(error).toBeUndefined();
    expect(converged).toBe(true);
    expect(balancing).toHaveLength(1);
    const b = balancing[0];
    const target = results.filter(r => r.nodeId === 'a1' || r.nodeId === 'a2').reduce((s, r) => s + r.designFlowM3h, 0);
    expect(b.targetFlowM3h).toBeCloseTo(target, 9);
    expect(b.setting).toBeLessThan(fittingMaxSetting(getFitting('IMISTADDN15')!));

    const set = edges.map(e => e.id === 'ea'
      ? { ...e, data: { ...e.data!, balancingValve: { type: 'IMISTADDN15', setting: b.setting } } } as PipeEdgeData
      : e);
    const h = solveHydraulics(nodes, set, temps(nodes), { supplyTemp: 55 });
    const q = h.edgeFlows.get('ea')!;
    // Auf das 0,1-U-Raster gerundet (nach oben, also eher etwas mehr)
    expect(q).toBeGreaterThanOrEqual(target * 0.97);
    expect(q).toBeLessThan(target * 1.25);
  });

  it('kein Strangventil am Hauptrohr der Pumpe nötig: Ventile ohne Leitung dahinter werden nicht ausgelegt', () => {
    const { nodes, edges } = strandNetwork();
    const e2 = edges.find(e => e.id === 'e2')!;
    (e2.data as PipeData).balancingValve = { type: 'IMISTADDN20' };
    const { balancing } = designValvePresets(nodes, edges, GP);
    expect(balancing).toHaveLength(0);
  });
});

describe('Rücklaufverschraubung', () => {
  it('Ventil ohne Voreinstellung: der Abgleich stellt die Rücklaufverschraubung ein', () => {
    const { nodes, edges } = strandNetwork({ lockshield: 'HeimeierRegulux' });
    const { results, converged } = designValvePresets(nodes, edges, GP);
    expect(converged).toBe(true);
    const by = new Map(results.map(r => [r.nodeId, r]));
    for (const id of ['a1', 'a2', 'b1']) expect(by.get(id)!.lockshieldSetting).toBeDefined();
    // nah + kleiner Bedarf → am stärksten gedrosselt
    expect(by.get('a2')!.lockshieldSetting!).toBeLessThan(by.get('a1')!.lockshieldSetting!);
    expect(by.get('a1')!.lockshieldSetting!).toBeLessThanOrEqual(by.get('b1')!.lockshieldSetting!);

    // eingestellt nachrechnen: jeder Heizkörper bekommt ungefähr seinen Auslegungsvolumenstrom
    const set = nodes.map(n => by.get(n.id)
      ? { ...n, data: { ...n.data, lockshield: { type: 'HeimeierRegulux', setting: by.get(n.id)!.lockshieldSetting } } } as HydraNode
      : n);
    const h = solveHydraulics(set, edges, temps(set), { supplyTemp: 55 });
    const hOpen = solveHydraulics(nodes, edges, temps(nodes), { supplyTemp: 55 });
    for (const id of ['a1', 'a2']) {
      const q = h.radiatorFlows.find(r => r.nodeId === id)!.flowM3h;
      const q0 = hOpen.radiatorFlows.find(r => r.nodeId === id)!.flowM3h;
      const target = by.get(id)!.designFlowM3h;
      expect(Math.abs(q - target)).toBeLessThan(Math.abs(q0 - target));
      expect(q).toBeGreaterThanOrEqual(target * 0.9);
    }
  });

  it('Ventil mit Voreinstellung: Rücklaufverschraubung bleibt, ihr Widerstand wird berücksichtigt', () => {
    const base = strandNetwork();
    const withLs = strandNetwork({ lockshield: 'HeimeierRegulux' });
    const asAv9 = (ns: HydraNode[], ls?: number) => ns.map(n => n.type === 'radiator'
      ? { ...n, data: { ...n.data, valveType: 'OventropAV9', valvePreset: 9, ...(ls != null ? { lockshield: { type: 'HeimeierRegulux', setting: ls } } : {}) } } as HydraNode
      : n);
    const r0 = designValvePresets(asAv9(base.nodes), base.edges, GP).results;
    const r1 = designValvePresets(asAv9(withLs.nodes, 0.5), withLs.edges, GP).results;
    for (const r of r1) expect(r.lockshieldSetting).toBeUndefined();
    // Die stark gedrosselte Verschraubung frisst Druck → gleiche oder höhere Stufe
    const p0 = new Map(r0.map(r => [r.nodeId, r.valvePreset]));
    expect(r1.some(r => r.valvePreset > p0.get(r.nodeId)!)).toBe(true);
    for (const r of r1) expect(r.valvePreset).toBeGreaterThanOrEqual(p0.get(r.nodeId)!);
  });
});
