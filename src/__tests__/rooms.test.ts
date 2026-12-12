/**
 * Mehrere Heizflächen in einem Raum: gemeinsame Raumdaten und Raumtemperatur,
 * Aufteilung der Heizlast bei der Auslegung, Gruppierung im Bericht.
 */
import { describe, it, expect } from 'vitest';
import { groupRooms, syncRoomFields, updateEmitterInRoom, roomNames } from '../engine/rooms';
import { designValvePresets } from '../engine/valveDesign';
import { runSimulation } from '../engine/simulation';
import { buildBalanceReport } from '../engine/balanceReport';
import { createDefaultNode, type HydraNode, type PipeEdgeData, type GlobalParams, type SourceData, type RadiatorData } from '../types';

const GP: GlobalParams = {
  outsideTemp: -10, simDuration: 6 * 3600, timeStep: 60, valveActuatorTime: 0,
  designSupplyTemp: 55, kvsMaxDpRadiator: 30000, kvsMaxFlowRadiator: 0.5,
  kvsMinSpread: 5, kvsDesignDeviationK: 2, externalHeatSources: [],
};

type RadSpec = { id: string; room?: string; nominalPower: number; loss: number; cap: number; startTemp?: number };

/** Quelle → Pumpe → Verteiler → je Heizkörper ein gleich langes Rohr. */
function network(rads: RadSpec[]) {
  const src = createDefaultNode('source', { x: 0, y: 0 }); src.id = 'src';
  (src.data as SourceData).supplyTemp = 55;
  const pump = createDefaultNode('pump', { x: 1, y: 0 }); pump.id = 'pump';
  Object.assign(pump.data, { mode: 'constant-pressure', constantPressure: 10000, applyCurveLimit: false });
  const t0 = createDefaultNode('tee', { x: 2, y: 0 }); t0.id = 't0';
  const nodes: HydraNode[] = [src, pump, t0];
  const edges: PipeEdgeData[] = [
    { id: 'e1', source: 'src', target: 'pump', type: 'pipe', data: { innerDiameter: 20, length: 1 } } as PipeEdgeData,
    { id: 'e2', source: 'pump', target: 't0', type: 'pipe', data: { innerDiameter: 20, length: 2 } } as PipeEdgeData,
  ];
  for (const r of rads) {
    const n = createDefaultNode('radiator', { x: 3, y: 0 }); n.id = r.id;
    Object.assign(n.data, {
      label: r.id, room: r.room, nominalPower: r.nominalPower, targetTemp: 21, roomStartTemp: r.startTemp ?? 18,
      roomHeatCapacity: r.cap, roomHeatLoss: r.loss, valveType: 'OventropAV9', valvePreset: 6,
    });
    nodes.push(n);
    edges.push({ id: `p-${r.id}`, source: 't0', target: r.id, type: 'pipe', data: { innerDiameter: 16, length: 5 } } as PipeEdgeData);
  }
  return { nodes, edges };
}

describe('Raumzuordnung', () => {
  it('gruppiert nach Raumname (Groß-/Kleinschreibung egal), sonst ein Raum je Heizfläche', () => {
    const { nodes } = network([
      { id: 'a', room: 'Wohnen', nominalPower: 1000, loss: 60, cap: 400 },
      { id: 'b', room: ' wohnen ', nominalPower: 1000, loss: 60, cap: 400 },
      { id: 'c', nominalPower: 1000, loss: 30, cap: 200 },
    ]);
    const idx = groupRooms(nodes);
    expect(idx.rooms).toHaveLength(2);
    expect(idx.rooms[0].memberIds).toEqual(['a', 'b']);
    expect(idx.rooms[0].name).toBe('Wohnen');
    expect(idx.rooms[1].named).toBe(false);
    expect(roomNames(nodes)).toEqual(['Wohnen']);
  });

  it('Beitritt übernimmt die Raumdaten, Änderungen gelten für alle Heizflächen des Raums', () => {
    let { nodes } = network([
      { id: 'a', room: 'Wohnen', nominalPower: 1000, loss: 60, cap: 400 },
      { id: 'b', nominalPower: 1000, loss: 25, cap: 150 },
      { id: 'c', nominalPower: 1000, loss: 30, cap: 200 },
    ]);
    nodes = updateEmitterInRoom(nodes, 'b', { room: 'Wohnen' });
    const b = nodes.find(n => n.id === 'b')!.data as RadiatorData;
    expect(b.roomHeatLoss).toBe(60);
    expect(b.roomHeatCapacity).toBe(400);

    nodes = updateEmitterInRoom(nodes, 'b', { targetTemp: 22, roomHeatLoss: 70, nominalPower: 1500 });
    const a = nodes.find(n => n.id === 'a')!.data as RadiatorData;
    expect(a.targetTemp).toBe(22);
    expect(a.roomHeatLoss).toBe(70);
    expect(a.nominalPower).toBe(1000); // Heizflächendaten bleiben getrennt
    // Heizfläche ohne Raumnamen bleibt unberührt
    expect((nodes.find(n => n.id === 'c')!.data as RadiatorData).roomHeatLoss).toBe(30);

    // Abweichende Altdaten: die erste Heizfläche gibt den Raum vor
    const drift = nodes.map(n => n.id === 'b' ? { ...n, data: { ...n.data, roomHeatLoss: 5 } } as HydraNode : n);
    expect((syncRoomFields(drift).find(n => n.id === 'b')!.data as RadiatorData).roomHeatLoss).toBe(70);
  });

  it('Simulation: zwei gleiche Heizkörper in einem Raum verhalten sich wie zwei halbe Räume', () => {
    const split = network([
      { id: 'a', nominalPower: 1200, loss: 30, cap: 200 },
      { id: 'b', nominalPower: 1200, loss: 30, cap: 200 },
    ]);
    const shared = network([
      { id: 'a', room: 'Wohnen', nominalPower: 1200, loss: 60, cap: 400 },
      { id: 'b', room: 'Wohnen', nominalPower: 1200, loss: 60, cap: 400 },
    ]);
    const s1 = runSimulation(split.nodes, split.edges, GP);
    const s2 = runSimulation(shared.nodes, shared.edges, GP);
    expect(s1.error).toBeUndefined();
    expect(s2.error).toBeUndefined();
    const last1 = s1.result[s1.result.length - 1], last2 = s2.result[s2.result.length - 1];
    const t = (p: typeof last1, id: string) => p.radiators.find(r => r.nodeId === id)!.roomTemp;
    expect(t(last2, 'a')).toBeCloseTo(t(last2, 'b'), 9);   // eine Raumtemperatur
    expect(t(last2, 'a')).toBeCloseTo(t(last1, 'a'), 2);   // Verlust/Kapazität einmal gezählt
    expect(s2.balance!.envelopeLossWh).toBeCloseTo(s1.balance!.envelopeLossWh, -1);
  });

  it('Simulation: ein kleiner und ein großer Heizkörper heizen gemeinsam einen Raum', () => {
    const shared = network([
      { id: 'small', room: 'Wohnen', nominalPower: 400, loss: 35, cap: 100 },
      { id: 'big', room: 'Wohnen', nominalPower: 2400, loss: 35, cap: 100 },
    ]);
    const s = runSimulation(shared.nodes, shared.edges, GP);
    const last = s.result[s.result.length - 1];
    const small = last.radiators.find(r => r.nodeId === 'small')!, big = last.radiators.find(r => r.nodeId === 'big')!;
    // Allein käme der kleine Heizkörper nie auf Soll – im gemeinsamen Raum schon
    expect(small.roomTemp).toBe(big.roomTemp);
    expect(small.roomTemp).toBeGreaterThan(20);
  });

  it('Auslegung: Heizlast nach Leistung aufgeteilt, Summe = Raumheizlast', () => {
    const { nodes, edges } = network([
      { id: 'a', room: 'Wohnen', nominalPower: 1000, loss: 50, cap: 400 },
      { id: 'b', room: 'Wohnen', nominalPower: 2000, loss: 50, cap: 400 },
      { id: 'c', nominalPower: 1500, loss: 30, cap: 200 },
    ]);
    const r = designValvePresets(nodes, edges, GP);
    expect(r.error).toBeUndefined();
    const q = (id: string) => r.results.find(x => x.nodeId === id)!.designHeatW!;
    const roomLoad = 50 * (18 - GP.outsideTemp);
    expect(q('a') + q('b')).toBeCloseTo(roomLoad, 6);
    expect(q('b') / q('a')).toBeCloseTo(2, 1);
    expect(q('c')).toBeCloseTo(30 * (18 - GP.outsideTemp), 6);
    // gleiche Last je Leistung → gleicher Auslegungsvolumenstrom je Watt
    const f = (id: string) => r.results.find(x => x.nodeId === id)!.designFlowM3h;
    expect(f('b') / f('a')).toBeCloseTo(2, 1);
  });

  it('Bericht: ein Raum mit zwei Heizflächen, Anteile ergeben die Raumheizlast', () => {
    const { nodes, edges } = network([
      { id: 'a', room: 'Wohnen', nominalPower: 1000, loss: 50, cap: 400 },
      { id: 'b', room: 'Wohnen', nominalPower: 2000, loss: 50, cap: 400 },
      { id: 'c', nominalPower: 1500, loss: 30, cap: 200 },
    ]);
    const rep = buildBalanceReport(nodes, edges, GP);
    expect(rep.rooms).toHaveLength(2);
    const wohnen = rep.rooms[0];
    expect(wohnen.emitters.map(e => e.nodeId)).toEqual(['a', 'b']);
    expect(wohnen.heatLoadW).toBeCloseTo(50 * (21 - GP.outsideTemp), 6);
    expect(wohnen.emitters.reduce((s, e) => s + e.heatShareW, 0)).toBeCloseTo(wohnen.heatLoadW, 6);
    expect(wohnen.heatW).toBeCloseTo(wohnen.emitters.reduce((s, e) => s + e.heatW, 0), 6);
    expect(rep.totalHeatLoadW).toBeCloseTo(wohnen.heatLoadW + 30 * (21 - GP.outsideTemp), 6);
    // gemeinsame Gleichgewichtstemperatur
    expect(wohnen.emitters[0].equilibriumTemp).toBe(wohnen.equilibriumTemp);
  });
});
