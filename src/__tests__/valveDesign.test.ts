import { describe, it, expect } from 'vitest';
import { designValvePresets, resolveSupplyTemp } from '../engine/valveDesign';
import { runSimulation } from '../engine/simulation';
import { createDefaultNode, type HydraNode, type PipeEdgeData, type GlobalParams, type RadiatorData, type SourceData } from '../types';
import { getValveInsert, valveKvsAt, DEFAULT_VALVE_INSERT_ID } from '../utils/valveInserts';
import valveInsertsExample from '../../examples/valve_inserts.json';

const AV9 = getValveInsert(DEFAULT_VALVE_INSERT_ID)!;

/** Zwei Heizkörper an einem Verteiler – unterschiedliche Last, gleiche Zieltemperatur. */
function twoRadiatorNetwork(
  radiatorData: Record<string, unknown>[] = [{}, {}],
  designDeviationK = 2,
) {
  const source = createDefaultNode('source', { x: 0, y: 0 });
  source.id = 'src';
  (source.data as SourceData).supplyTemp = 70;

  const pump = createDefaultNode('pump', { x: 100, y: 0 });
  pump.id = 'pump';
  Object.assign(pump.data, { mode: 'constant-pressure', constantPressure: 10000, applyCurveLimit: false });

  const tee = createDefaultNode('tee', { x: 200, y: 0 });
  tee.id = 'tee';

  const nodes: HydraNode[] = [source, pump, tee];
  const edges: PipeEdgeData[] = [
    { id: 'e1', source: 'src', target: 'pump', type: 'pipe', data: { innerDiameter: 20, length: 1 } },
    { id: 'e2', source: 'pump', target: 'tee', type: 'pipe', data: { innerDiameter: 20, length: 3 } },
  ] as PipeEdgeData[];

  radiatorData.forEach((data, i) => {
    const r = createDefaultNode('radiator', { x: 300, y: i * 100 });
    r.id = `rad${i}`;
    Object.assign(r.data, {
      label: `HK ${i}`, nominalPower: 1500, kVs: 0.4, targetTemp: 20,
      proportionalBand: 2, roomStartTemp: 18, roomHeatCapacity: 200, roomHeatLoss: 50,
      ...data,
    });
    nodes.push(r);
    edges.push({
      id: `e${i + 3}`, source: 'tee', target: r.id, type: 'pipe',
      data: { innerDiameter: 15, length: 4 },
    } as PipeEdgeData);
  });

  const globalParams: GlobalParams = {
    outsideTemp: -5, simDuration: 14 * 3600, timeStep: 60, valveActuatorTime: 0,
    designSupplyTemp: 70, kvsMaxDpRadiator: 10000, kvsMaxFlowRadiator: 0.5,
    kvsMinSpread: 3, kvsDesignDeviationK: designDeviationK, externalHeatSources: [],
  };

  return { nodes, edges, globalParams };
}

function applyDesign(nodes: HydraNode[], results: { nodeId: string; valveType: string; valvePreset: number }[]) {
  const byId = new Map(results.map(r => [r.nodeId, r]));
  return nodes.map(n => {
    const r = byId.get(n.id);
    return r ? { ...n, data: { ...n.data, valveType: r.valveType, valvePreset: r.valvePreset } } : n;
  }) as HydraNode[];
}

describe('Zielauslegung der Ventilvoreinstellung', () => {
  it('weist jedem Heizkörper einen Ventileinsatz mit Voreinstellung zu', () => {
    const { nodes, edges, globalParams } = twoRadiatorNetwork();
    const { results, error } = designValvePresets(nodes, edges, globalParams);
    expect(error).toBeUndefined();
    expect(results.map(r => r.nodeId)).toEqual(['rad0', 'rad1']);
    for (const r of results) {
      expect(r.valveType).toBe('OventropAV9');
      expect(r.valvePreset).toBeGreaterThanOrEqual(1);
      expect(r.valvePreset).toBeLessThanOrEqual(AV9.presetCount);
      expect(r.designDeviationK).toBe(2);
      expect(r.designRoomTemp).toBeCloseTo(18, 9);
      expect(r.designFlowM3h).toBeGreaterThan(0);
    }
  });

  it('wählt die kleinste Stufe, deren kV-Wert den Bedarf deckt', () => {
    const { nodes, edges, globalParams } = twoRadiatorNetwork();
    const { results } = designValvePresets(nodes, edges, globalParams);
    for (const r of results) {
      expect(r.presetKv).toBeGreaterThanOrEqual(r.requiredKv - 1e-9);
      if (r.valvePreset > 1) {
        // …und die nächstkleinere Stufe reicht nicht
        expect(valveKvsAt(AV9, r.valvePreset - 1, r.designDeviationK)).toBeLessThan(r.requiredKv);
      }
    }
  });

  it('kleinere Auslegungs-Regeldifferenz ⇒ größere Voreinstellung', () => {
    const presetsFor = (dev: number) => {
      const { nodes, edges, globalParams } = twoRadiatorNetwork([{}, {}], dev);
      return designValvePresets(nodes, edges, globalParams).results.map(r => r.valvePreset);
    };
    const [p1, p2] = presetsFor(1);
    const [q1, q2] = presetsFor(2);
    const [r1, r2] = presetsFor(3);
    expect(p1).toBeGreaterThanOrEqual(q1);
    expect(q1).toBeGreaterThanOrEqual(r1);
    expect(p2).toBeGreaterThanOrEqual(q2);
    expect(q2).toBeGreaterThanOrEqual(r2);
  });

  it('ist stabil: erneutes Auslegen auf dem Ergebnis ändert nichts', () => {
    // Der verfügbare Druck hängt von den Voreinstellungen ab → die Auslegung
    // muss ein Fixpunkt sein, sonst wanderte sie bei jedem Klick weiter.
    const { nodes, edges, globalParams } = twoRadiatorNetwork();
    const first = designValvePresets(nodes, edges, globalParams);
    expect(first.converged).toBe(true);

    const again = designValvePresets(applyDesign(nodes, first.results), edges, globalParams);
    expect(again.converged).toBe(true);
    expect(again.results.map(r => r.valvePreset)).toEqual(first.results.map(r => r.valvePreset));
    expect(again.results.map(r => r.requiredKv)).toEqual(first.results.map(r => r.requiredKv));
  });

  it('lässt Heizkörper ohne verfügbaren Differenzdruck aus', () => {
    // Heizkörper ohne Zulauf (nicht an den Verteiler angeschlossen)
    const { nodes, edges, globalParams } = twoRadiatorNetwork();
    const isolated = nodes.map(n => n.id === 'rad1' ? { ...n, id: 'rad-isoliert' } : n);
    const { results } = designValvePresets(isolated, edges, globalParams);
    expect(results.map(r => r.nodeId)).toEqual(['rad0']);
  });

  it('meldet einen Hydraulikfehler (keine Pumpe)', () => {
    const source = createDefaultNode('source', { x: 0, y: 0 });
    const rad = createDefaultNode('radiator', { x: 100, y: 0 });
    const edges: PipeEdgeData[] = [
      { id: 'e1', source: source.id, target: rad.id, type: 'pipe', data: { innerDiameter: 15, length: 2 } },
    ] as PipeEdgeData[];
    const { globalParams } = twoRadiatorNetwork();
    const { results, error } = designValvePresets([source, rad], edges, globalParams);
    expect(results).toEqual([]);
    expect(error).toBeTruthy();
  });

  it('bestimmt die Vorlauftemperatur aus dem Netz', () => {
    const { nodes, globalParams } = twoRadiatorNetwork();
    expect(resolveSupplyTemp(nodes, globalParams)).toBe(70);
    expect(resolveSupplyTemp(nodes, { ...globalParams, designSupplyTemp: 55 })).toBe(70);
    const withoutSource = nodes.filter(n => n.type !== 'source');
    expect(resolveSupplyTemp(withoutSource, { ...globalParams, designSupplyTemp: 55 })).toBe(55);
  });
});

describe('Beispielprojekt „Ventileinsätze AV9"', () => {
  it('enthält die Voreinstellungen, die die Auslegung liefert', () => {
    const net = valveInsertsExample as unknown as {
      nodes: HydraNode[]; edges: PipeEdgeData[]; globalParams: GlobalParams;
    };
    const { results, error } = designValvePresets(net.nodes, net.edges, net.globalParams);
    expect(error).toBeUndefined();
    expect(results.length).toBe(2);

    const designed = new Map(results.map(r => [r.nodeId, r.valvePreset]));
    const radiators = net.nodes.filter(n => n.type === 'radiator');
    expect(radiators.map(n => (n.data as RadiatorData).valveType)).toEqual(['OventropAV9', 'OventropAV9']);
    // Das Beispiel ist mit dem Auslegungsergebnis gespeichert
    expect(radiators.map(n => (n.data as RadiatorData).valvePreset))
      .toEqual(radiators.map(n => designed.get(n.id)));
  });
});

describe('Auslegung und Simulation im Zusammenspiel', () => {
  it('beide Räume bleiben nahe der Zieltemperatur (Abgleich wirkt)', () => {
    // Gleiche Zieltemperatur, sehr unterschiedliche Heizflächen – beide
    // ausreichend dimensioniert (Bedarf ≈ 83 % der Normleistung).
    const { nodes, edges, globalParams } = twoRadiatorNetwork([
      { nominalPower: 3000, roomHeatLoss: 100, targetTemp: 20 },
      { nominalPower: 1500, roomHeatLoss: 50, targetTemp: 20 },
    ]);
    const { results } = designValvePresets(nodes, edges, globalParams);
    const designed = applyDesign(nodes, results);
    const { result } = runSimulation(designed, edges, globalParams);
    const last = result[result.length - 1].radiators;
    const deviations = last.map(r => 20 - r.roomTemp);
    for (const dev of deviations) {
      expect(dev).toBeGreaterThan(0.2);   // bleibende Regelabweichung
      expect(dev).toBeLessThan(3);
    }
    // Trotz unterschiedlicher Last liegen beide Räume dicht beieinander
    expect(Math.abs(deviations[0] - deviations[1])).toBeLessThan(1);
  });
});

describe('Auslegung im Auslegungszustand des Netzes', () => {
  /**
   * Räume, die auf Soll starten, haben geschlossene Ventile. Die Auslegung
   * muss trotzdem mit den Leitungsverlusten bei Auslegungsdurchfluss rechnen –
   * sie darf nicht davon abhängen, ob der Raum auf oder unter Soll startet.
   */
  it('gleiche Voreinstellung für Start auf Soll und Start auf Soll − Regelabweichung', () => {
    const outside = -5, target = 20, dev = 2;
    const loss = 50;
    // gleiche Heizlast (Auslegung rechnet sie bei der Starttemperatur)
    const lossBelow = loss * (target - outside) / (target - dev - outside);
    const longLine = (net: ReturnType<typeof twoRadiatorNetwork>) => ({
      ...net,
      edges: net.edges.map(e => e.id === 'e3' ? { ...e, data: { innerDiameter: 10, length: 25 } } as PipeEdgeData : e),
    });
    const atSetpoint = longLine(twoRadiatorNetwork([
      { roomStartTemp: target, roomHeatLoss: loss, nominalPower: 1800 }, { roomStartTemp: target, roomHeatLoss: loss, nominalPower: 1800 },
    ]));
    const below = longLine(twoRadiatorNetwork([
      { roomStartTemp: target - dev, roomHeatLoss: lossBelow, nominalPower: 1800 }, { roomStartTemp: target - dev, roomHeatLoss: lossBelow, nominalPower: 1800 },
    ]));
    const a = designValvePresets(atSetpoint.nodes, atSetpoint.edges, atSetpoint.globalParams);
    const b = designValvePresets(below.nodes, below.edges, below.globalParams);
    expect(a.error).toBeUndefined();
    expect(a.results.map(r => r.valvePreset)).toEqual(b.results.map(r => r.valvePreset));
    // der Heizkörper an der langen, dünnen Leitung braucht eine größere Stufe
    const far = a.results.find(r => r.nodeId === 'rad0')!, near = a.results.find(r => r.nodeId === 'rad1')!;
    expect(far.valvePreset).toBeGreaterThan(near.valvePreset);
  });
});

describe('Auslegungsspreizung', () => {
  it('legt den Volumenstrom auf Last / (ρ·c·σ) aus statt nur auf den Wärmebedarf', () => {
    const net = twoRadiatorNetwork([{ nominalPower: 3000 }, { nominalPower: 3000 }]);
    const plain = designValvePresets(net.nodes, net.edges, net.globalParams);
    const sigma = designValvePresets(net.nodes, net.edges, { ...net.globalParams, designSpreadK: 4 });
    for (const r of sigma.results) {
      expect(r.designFlowM3h).toBeCloseTo(r.designHeatW! / (975 * 4180 * 4) * 3600, 6);
      const p = plain.results.find(x => x.nodeId === r.nodeId)!;
      expect(r.designFlowM3h).toBeGreaterThan(p.designFlowM3h);
      expect(r.valvePreset).toBeGreaterThanOrEqual(p.valvePreset);
    }
  });
});

describe('Statischer Abgleich im Auslegungszustand', () => {
  it('zeigt auch bei Räumen auf Soll Volumenstrom und Leistung (Ventile offen)', async () => {
    const { solveStaticBalance } = await import('../engine/balanceReport');
    const valve = { valveType: 'OventropAV9', valvePreset: 5, roomStartTemp: 20 };
    const net = twoRadiatorNetwork([valve, valve]);
    const h = solveStaticBalance(net.nodes, net.edges, net.globalParams);
    for (const r of h.radiatorFlows) expect(r.flowM3h).toBeGreaterThan(0.005);
  });
});

describe('Auslegungsspreizung bei offenen Ventilen', () => {
  it('ein dauerhaft offenes Ventil wird auf den Wärmebedarf ausgelegt, nicht auf die Spreizung', () => {
    const net = twoRadiatorNetwork([{ nominalPower: 3000, valveControl: 'open' }, { nominalPower: 3000 }]);
    const plain = designValvePresets(net.nodes, net.edges, net.globalParams);
    const sigma = designValvePresets(net.nodes, net.edges, { ...net.globalParams, designSpreadK: 4 });
    const open = (r: typeof sigma) => r.results.find(x => x.nodeId === 'rad0')!;
    expect(open(sigma).designFlowM3h).toBeCloseTo(open(plain).designFlowM3h, 9);
    const ctrl = sigma.results.find(x => x.nodeId === 'rad1')!;
    expect(ctrl.designFlowM3h).toBeCloseTo(ctrl.designHeatW! / (975 * 4180 * 4) * 3600, 6);
  });
});

describe('Durchflussmesser bei hohem Differenzdruck', () => {
  it('die Stellung gibt genau den angezeigten Durchfluss frei, auch über der Δp-Grenze', async () => {
    const { solveStaticBalance } = await import('../engine/balanceReport');
    const fm = { valveType: 'VerteilerFlowmeter', nominalPower: 800, valveControl: 'open' };
    const net = twoRadiatorNetwork([fm, fm]);
    // 40 kPa Pumpendruck: am Ventil deutlich mehr als die 100-mbar-Grenze
    const gp = { ...net.globalParams, designSupplyTemp: 45 };
    const nodes = net.nodes.map(n => n.id === 'pump'
      ? { ...n, data: { ...n.data, constantPressure: 40000 } } : n) as HydraNode[];
    (nodes.find(n => n.id === 'src')!.data as SourceData).supplyTemp = 45;
    const d = designValvePresets(nodes, net.edges, gp);
    expect(d.results).toHaveLength(2);
    const designed = nodes.map(n => {
      const r = d.results.find(x => x.nodeId === n.id);
      return r ? { ...n, data: { ...n.data, valvePreset: r.valvePreset, valveFlowSettingLpm: r.flowSettingLpm } } : n;
    }) as HydraNode[];
    const h = solveStaticBalance(designed, net.edges, gp);
    for (const r of d.results) {
      expect(r.flowSettingLpm).toBeGreaterThan(0);
      const lpm = h.radiatorFlows.find(f => f.nodeId === r.nodeId)!.flowM3h * 1000 / 60;
      // Stellung auf 0,01 aufgerundet → höchstens wenige Prozent darüber
      expect(lpm).toBeGreaterThanOrEqual(r.flowSettingLpm! * 0.99);
      expect(lpm).toBeLessThan(r.flowSettingLpm! * 1.05);
    }
  });
});
