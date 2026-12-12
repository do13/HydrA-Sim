import { describe, it, expect } from 'vitest';
import { buildBalanceReport } from '../engine/balanceReport';
import ex from '../../examples/fussbodenheizung_mischer.json';
import type { HydraNode, PipeEdgeData, GlobalParams, RadiatorData } from '../types';

describe('Druckbericht hydraulischer Abgleich', () => {
  const nodes = ex.nodes as unknown as HydraNode[];
  const edges = ex.edges as unknown as PipeEdgeData[];
  const gp = ex.globalParams as unknown as GlobalParams;
  const r = buildBalanceReport(nodes, edges, gp);

  it('führt jede Heizfläche mit Heizlast, Ventil und Volumenstrom auf', () => {
    expect(r.error).toBeUndefined();
    const rads = nodes.filter(n => n.type === 'radiator');
    expect(r.emitters).toHaveLength(rads.length);
    expect(r.rooms).toHaveLength(rads.length);
    for (const row of r.emitters) {
      const d = rads.find(n => n.id === row.nodeId)!.data as RadiatorData;
      expect(row.heatLoadW).toBeCloseTo(d.roomHeatLoss * (d.targetTemp - gp.outsideTemp), 6);
      expect(row.flowLh).toBeGreaterThan(0);
      expect(row.valve).not.toBe('');
    }
  });

  it('Summen passen zu den Zeilen und die Räume hinter dem Mischer sind zugeordnet', () => {
    expect(r.totalHeatLoadW).toBeCloseTo(r.rooms.reduce((s, x) => s + x.heatLoadW, 0), 6);
    expect(r.totalHeatW).toBeCloseTo(r.rooms.reduce((s, x) => s + x.heatW, 0), 6);
    expect(r.mixers).toHaveLength(1);
    expect(r.emitters.some(x => x.circuit)).toBe(true);
    expect(r.pump?.pressureMbar).toBeGreaterThan(0);
  });

  it('listet Strangregulierventile mit Einstellung', () => {
    const e2 = edges.map((e, i) => i === 0 ? { ...e, data: { ...e.data!, balancingValve: { type: 'IMISTADDN15', setting: 2 } } } : e);
    const r2 = buildBalanceReport(nodes, e2, gp);
    expect(r2.balancingValves).toHaveLength(1);
    expect(r2.balancingValves[0].setting).toBe('2 U');
  });
});
