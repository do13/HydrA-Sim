/**
 * Weitere Ventiltypen der Datenbank.
 *
 * - **Oventrop A**: Ventil ohne Voreinstellung (eine einzige Stufe)
 * - **Danfoss RA-N**: 8 Voreinstellstufen
 * - **Danfoss RA-DV**: Differenzdruckregler (50 mbar über dem Einsatz) mit
 *   eigenen Kurven nach Danfoss-Datenblatt (01/2026) und einem kV-Wert 0,6
 *   **vor dem Regler** (Druckverlust des Reglers selbst) – zusammen 0,1 bar
 *   Mindestdifferenzdruck bei 135 l/h
 *
 * Der RA-DV ist der einzige „dynamische" Typ: der Regler hält einen festen
 * Differenzdruck über dem Ventileinsatz, der Volumenstrom ist dadurch nach oben
 * begrenzt und unabhängig vom zur Verfügung stehenden Druck.
 */

import { describe, it, expect } from 'vitest';
import {
  VALVE_INSERTS, designValvePreset, getValveInsert,
  valveDesignFlowM3h, valveFullOpenKvs, valveKvsAt, valvePresets,
  valveRegulatedFlowM3h, valveRelativeOpening,
  valveRequiredUpstreamPressurePa, valveUpstreamLossPa,
} from '../utils/valveInserts';
import { radiatorEquilibriumTemp, radiatorRegulatedFlow, solveHydraulics } from '../engine/hydraulics';
import { runSimulation } from '../engine/simulation';
import { createDefaultNode, type GlobalParams, type HydraNode, type PipeEdgeData, type RadiatorData } from '../types';

const OVENTROP = getValveInsert('OventropA')!;
const RA_N = getValveInsert('DanfossRAN')!;
const RA_DV = getValveInsert('DanfossRADV')!;

const RA_N_1K = [0.04, 0.09, 0.15, 0.22, 0.28, 0.33, 0.36, 0.43];
const RA_N_2K = [0.04, 0.09, 0.16, 0.25, 0.36, 0.43, 0.52, 0.73];

/** Reihenschaltung (Widerstandsraum): 1/kV² addiert sich. */
const seriesKv = (kv: number, extra: number[] = []) =>
  1 / Math.sqrt(1 / (kv * kv) + extra.reduce((s, k) => s + 1 / (k * k), 0));

describe('Ventildatenbank – Oventrop A', () => {
  it('ist in der Datenbank und hat genau eine Stufe', () => {
    expect(VALVE_INSERTS).toContain(OVENTROP);
    expect(getValveInsert('OventropA')?.name).toBe('Oventrop A');
    expect(OVENTROP.presetCount).toBe(1);
    expect(valvePresets(OVENTROP)).toEqual([1]);
  });

  it('gibt die tabellierten kV-Werte exakt zurück', () => {
    expect(valveKvsAt(OVENTROP, 1, 1)).toBeCloseTo(0.50, 9);
    expect(valveKvsAt(OVENTROP, 1, 1.5)).toBeCloseTo(0.73, 9);
    expect(valveKvsAt(OVENTROP, 1, 2)).toBeCloseTo(0.95, 9);
    expect(valveKvsAt(OVENTROP, 1, 4)).toBeCloseTo(1.35, 9);
  });

  it('interpoliert zwischen den Stützstellen und ist ab 4 K voll offen', () => {
    expect(valveKvsAt(OVENTROP, 1, 1.25)).toBeCloseTo((0.50 + 0.73) / 2, 9);
    expect(valveKvsAt(OVENTROP, 1, 3)).toBeCloseTo((0.95 + 1.35) / 2, 9);
    expect(valveKvsAt(OVENTROP, 1, 8)).toBeCloseTo(1.35, 9);
    expect(valveKvsAt(OVENTROP, 1, 0)).toBe(0);
    expect(valveRelativeOpening(OVENTROP, 1, 4)).toBeCloseTo(1, 9);
  });

  it('klemmt unbekannte Voreinstellungen auf die einzige Stufe', () => {
    expect(valveKvsAt(OVENTROP, 5, 2)).toBeCloseTo(0.95, 9);
    expect(valveFullOpenKvs(OVENTROP, 3)).toBeCloseTo(1.35, 9);
    expect(designValvePreset(OVENTROP, 0.3, 2)).toBe(1);
    expect(designValvePreset(OVENTROP, 5, 2)).toBe(1); // auch wenn es nicht reicht
  });
});

describe('Ventildatenbank – Danfoss RA-N', () => {
  it('hat 8 Voreinstellstufen', () => {
    expect(RA_N.presetCount).toBe(8);
    expect(valvePresets(RA_N)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(RA_N.regulatedDpPa).toBeUndefined();
    expect(RA_N.upstreamKvs).toBeUndefined();
  });

  it('gibt die tabellierten kV-Werte exakt zurück', () => {
    RA_N_1K.forEach((kv, i) => expect(valveKvsAt(RA_N, i + 1, 1)).toBeCloseTo(kv, 9));
    RA_N_2K.forEach((kv, i) => expect(valveKvsAt(RA_N, i + 1, 2)).toBeCloseTo(kv, 9));
    expect(valveKvsAt(RA_N, 8, 4)).toBeCloseTo(0.90, 9);
  });

  it('leitet die unbekannten voll-offen-Werte über das Reihenwiderstandsmodell ab', () => {
    const r = (kv: number) => 1 / (kv * kv);
    const deltaR = (p: number) => r(valveFullOpenKvs(RA_N, p)) - r(RA_N_2K[p - 1]);
    for (let p = 1; p <= 8; p++) expect(deltaR(p)).toBeCloseTo(deltaR(8), 6);
    for (let p = 2; p <= 8; p++) {
      expect(valveFullOpenKvs(RA_N, p)).toBeGreaterThan(valveFullOpenKvs(RA_N, p - 1));
    }
  });

  it('ist monoton in Voreinstellung und Regelabweichung', () => {
    for (const dev of [0.5, 1, 1.5, 2, 3, 4]) {
      for (let p = 2; p <= 8; p++) {
        expect(valveKvsAt(RA_N, p, dev)).toBeGreaterThan(valveKvsAt(RA_N, p - 1, dev));
      }
    }
    for (let p = 1; p <= 8; p++) {
      for (const dev of [0.5, 1, 2, 3]) {
        expect(valveKvsAt(RA_N, p, dev + 0.5)).toBeGreaterThanOrEqual(valveKvsAt(RA_N, p, dev));
      }
    }
  });
});

describe('Ventildatenbank – Danfoss RA-DV', () => {
  // Danfoss-Datenblatt „Dynamic Valve™ RA-DV" (AI125086402935de, 01/2026):
  // max. Durchfluss [l/h] je Voreinstellung 1 … 7, N bei 0,1 bar
  const DS_FULL = [10, 15, 20, 35, 50, 80, 100, 135];   // voller Hub (TWA)
  const DS_XP1 = [10, 14, 19, 31, 40, 50, 57, 65];       // React, Xp 1 K
  const DS_XP2 = [10, 15, 20, 35, 49, 74, 85, 110];      // React, Xp 2 K
  const REG_BAR = 0.05;                                   // Regeldruck über dem Einsatz
  const UP_KV = 0.6;                                      // Element vor dem Regler
  /** Durchfluss [l/h], den der Regler bei kV_Einsatz freigibt. */
  const capLh = (kvInsert: number) => kvInsert * Math.sqrt(REG_BAR) * 1000;

  it('ist ein dynamisches Ventil mit Differenzdruckregler 50 mbar und kV 0,6 davor', () => {
    expect(RA_DV.presetCount).toBe(8);
    expect(RA_DV.regulatedDpPa).toBe(5000); // 50 mbar
    expect(RA_DV.upstreamKvs).toEqual([UP_KV]);
  });

  it('braucht bei Voreinstellung N und 135 l/h die 0,1 bar Mindestdifferenzdruck des Datenblatts', () => {
    const required = valveRequiredUpstreamPressurePa(RA_DV, 8, 4)!;
    expect(valveRegulatedFlowM3h(RA_DV, 8, 4)! * 1000).toBeCloseTo(135, -1);
    expect(required / 1e5).toBeGreaterThan(0.095);
    expect(required / 1e5).toBeLessThan(0.105);
  });

  it('gibt je Voreinstellung genau die Datenblatt-Durchflüsse frei (React-Fühler, voller Hub)', () => {
    RA_DV.curves.forEach(c => {
      const ds = c.deviationK === 1 ? DS_XP1 : DS_XP2;
      c.kvs.forEach((kv, i) => expect(capLh(kv)).toBeCloseTo(ds[i], 9));
    });
    RA_DV.fullOpenKvs.forEach((kv, i) => expect(capLh(kv!)).toBeCloseTo(DS_FULL[i], 9));
    // Über die Reglergrenze ausgedrückt (l/h)
    for (const p of valvePresets(RA_DV)) {
      expect(valveRegulatedFlowM3h(RA_DV, p, 1)! * 1000).toBeCloseTo(DS_XP1[p - 1], 9);
      expect(valveRegulatedFlowM3h(RA_DV, p, 2)! * 1000).toBeCloseTo(DS_XP2[p - 1], 9);
      expect(valveRegulatedFlowM3h(RA_DV, p, 4)! * 1000).toBeCloseTo(DS_FULL[p - 1], 9);
    }
  });

  it('hat eigene Kurven, unabhängig vom RA-N', () => {
    expect(RA_DV.curves).not.toBe(RA_N.curves);
    expect(RA_DV.curves[0].kvs).not.toEqual(RA_N.curves[0].kvs);
    expect(RA_DV.fullOpenKvs).not.toBe(RA_N.fullOpenKvs);
  });

  it('ist monoton in Voreinstellung und Regelabweichung', () => {
    for (const dev of [1, 2, 3, 4]) {
      for (let p = 2; p <= 8; p++) {
        expect(valveKvsAt(RA_DV, p, dev)).toBeGreaterThanOrEqual(valveKvsAt(RA_DV, p - 1, dev));
      }
    }
    for (const p of valvePresets(RA_DV)) {
      expect(valveKvsAt(RA_DV, p, 2)).toBeGreaterThanOrEqual(valveKvsAt(RA_DV, p, 1));
      expect(valveFullOpenKvs(RA_DV, p)).toBeGreaterThanOrEqual(valveKvsAt(RA_DV, p, 2));
    }
  });

  it('beschreibt mit kV 0,6 den Druckverlust des Reglers (Element vor dem Regler)', () => {
    // Wirksamer kV-Wert = Reihenschaltung aus Einsatz und vorgeschaltetem Element
    // (gilt, solange der Regler nicht regeln kann).
    RA_DV.curves.forEach(c => {
      c.kvs.forEach((kv, i) => {
        expect(valveKvsAt(RA_DV, i + 1, c.deviationK)).toBeCloseTo(seriesKv(kv, [UP_KV]), 9);
        expect(valveKvsAt(RA_DV, i + 1, c.deviationK)).toBeLessThan(kv);
      });
    });
    expect(valveFullOpenKvs(RA_DV, 8)).toBeCloseTo(seriesKv(0.135 / Math.sqrt(REG_BAR), [UP_KV]), 9);
    expect(RA_N.upstreamKvs).toBeUndefined();
  });

  it('fordert bei großen Volumenströmen einen höheren Vordruck', () => {
    // Δp_vor = (V̇/kV_vor)² · 1 bar; nötig = Regeldruck (50 mbar) + Verlust vor dem Regler
    const loss = (flow: number) => 1e5 * Math.pow(flow / UP_KV, 2);
    expect(valveUpstreamLossPa(RA_DV, 0.11)).toBeCloseTo(loss(0.11), 6);
    expect(valveUpstreamLossPa(RA_DV, 0)).toBe(0);
    expect(valveUpstreamLossPa(RA_N, 0.11)).toBe(0); // kein Regler

    const required = valveRequiredUpstreamPressurePa(RA_DV, 8, 2)!;
    expect(required).toBeCloseTo(5000 + loss(0.110), 6); // 110 l/h bei 2 K
    expect(valveRequiredUpstreamPressurePa(RA_N, 8, 2)).toBeUndefined();

    // Der Verlust wächst quadratisch mit dem Volumenstrom
    expect(valveRequiredUpstreamPressurePa(RA_DV, 8, 2, 0.22)! - 5000).toBeCloseTo(4 * loss(0.11), 3);
  });

  it('die Durchflussbegrenzung entspricht genau der Vordruck-Anforderung', () => {
    const cap = valveRegulatedFlowM3h(RA_DV, 8, 2)!;
    const required = valveRequiredUpstreamPressurePa(RA_DV, 8, 2)!;
    expect(valveDesignFlowM3h(RA_DV, 8, 2, required)).toBeCloseTo(cap, 6);
    expect(valveKvsAt(RA_DV, 8, 2) * Math.sqrt(required / 1e5)).toBeCloseTo(cap, 6);
    expect(valveDesignFlowM3h(RA_DV, 8, 2, 0.99 * required)).toBeLessThan(cap);
    expect(valveDesignFlowM3h(RA_DV, 8, 2, 1.5 * required)).toBeCloseTo(cap, 6);
  });

  it('begrenzt den Volumenstrom auf kV_Einsatz · √(Δp_reg/1 bar)', () => {
    // 50 mbar = 0,05 bar
    const kvInsert82 = RA_DV.curves[1].kvs[7];
    expect(valveRegulatedFlowM3h(RA_DV, 8, 2)).toBeCloseTo(kvInsert82 * Math.sqrt(REG_BAR), 9);
    expect(valveRegulatedFlowM3h(RA_DV, 8, 2)).toBeCloseTo(0.110, 9);  // Datenblatt: 110 l/h
    expect(valveRegulatedFlowM3h(RA_DV, 8, 1)).toBeCloseTo(0.065, 9);  // 65 l/h
    expect(valveRegulatedFlowM3h(RA_DV, 8, 4)).toBeCloseTo(0.135, 9);  // 135 l/h
    expect(valveRegulatedFlowM3h(RA_DV, 4, 4)).toBeCloseTo(0.035, 9);  // 35 l/h
    expect(valveRegulatedFlowM3h(RA_DV, 8, 0)).toBe(0);
    expect(valveRegulatedFlowM3h(RA_N, 8, 2)).toBeUndefined();
    expect(valveRegulatedFlowM3h(OVENTROP, 1, 2)).toBeUndefined();
  });

  it('begrenzt den Durchfluss nur, solange der Vordruck reicht', () => {
    const cap = valveRegulatedFlowM3h(RA_DV, 8, 2)!;
    expect(valveDesignFlowM3h(RA_DV, 8, 2, 40000)).toBeCloseTo(cap, 9);
    // bei genau dem Regeldruck noch nicht: das vorgeschaltete Element braucht selbst Druck
    expect(valveDesignFlowM3h(RA_DV, 8, 2, 5000))
      .toBeCloseTo(valveKvsAt(RA_DV, 8, 2) * Math.sqrt(REG_BAR), 9);
    const low = valveDesignFlowM3h(RA_DV, 8, 2, 2000);
    expect(low).toBeLessThan(cap);
    expect(low).toBeCloseTo(valveKvsAt(RA_DV, 8, 2) * Math.sqrt(2000 / 1e5), 9);
    expect(valveDesignFlowM3h(RA_N, 8, 2, 40000)).toBeCloseTo(valveKvsAt(RA_N, 8, 2) * Math.sqrt(0.4), 9);
  });

  it('legt die Voreinstellung nach dem freigegebenen Volumenstrom aus', () => {
    const dp = 15000;
    const requiredKv = 0.15;
    const requiredFlow = requiredKv * Math.sqrt(dp / 1e5);
    // Der Regler gibt nur k_V(Einsatz) · √0,05 frei – das ist maßgebend
    const preset = designValvePreset(RA_DV, requiredKv, 2, dp);
    expect(valveRegulatedFlowM3h(RA_DV, preset, 2)!).toBeGreaterThanOrEqual(requiredFlow);
    expect(valveRegulatedFlowM3h(RA_DV, preset - 1, 2)!).toBeLessThan(requiredFlow);
  });
});

// ── Engine: dynamisches Ventil ────────────────────────────────────────────────

function radiatorData(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    label: 'HK Test', nominalPower: 1500, kVs: 0.4,
    valveType: RA_DV.id, valvePreset: 8,
    targetTemp: 20, roomStartTemp: 15,
    roomHeatCapacity: 200, roomHeatLoss: 50,
    ...overrides,
  };
}

/** Ein Heizkörper, Pumpe mit fester Druckdifferenz. */
function singleCircuit(pressurePa: number, overrides: Record<string, unknown> = {}, roomTemp = 15) {
  const source = createDefaultNode('source', { x: 0, y: 0 });
  source.id = 'src';
  (source.data as { supplyTemp: number }).supplyTemp = 70;

  const pump = createDefaultNode('pump', { x: 100, y: 0 });
  pump.id = 'pump';
  Object.assign(pump.data, { mode: 'constant-pressure', constantPressure: pressurePa, applyCurveLimit: false });

  const rad = createDefaultNode('radiator', { x: 300, y: 0 });
  rad.id = 'rad';
  Object.assign(rad.data, radiatorData({ roomStartTemp: roomTemp, ...overrides }));

  const edges: PipeEdgeData[] = [
    { id: 'e1', source: 'src', target: 'pump', type: 'pipe', data: { innerDiameter: 20, length: 1 } },
    { id: 'e2', source: 'pump', target: 'rad', type: 'pipe', data: { innerDiameter: 15, length: 3 } },
  ] as PipeEdgeData[];

  return { nodes: [source, pump, rad] as HydraNode[], edges, rad };
}

/** Zwei parallel geschaltete Heizkörper an einem Verteiler. */
function twoRadiatorCircuit(pressurePa: number, data1: Record<string, unknown>, data2: Record<string, unknown>) {
  const source = createDefaultNode('source', { x: 0, y: 0 });
  source.id = 'src';
  (source.data as { supplyTemp: number }).supplyTemp = 70;

  const pump = createDefaultNode('pump', { x: 100, y: 0 });
  pump.id = 'pump';
  Object.assign(pump.data, { mode: 'constant-pressure', constantPressure: pressurePa, applyCurveLimit: false });

  const tee = createDefaultNode('tee', { x: 200, y: 0 });
  tee.id = 'tee';

  const rad1 = createDefaultNode('radiator', { x: 350, y: -50 });
  rad1.id = 'rad1';
  Object.assign(rad1.data, radiatorData(data1));

  const rad2 = createDefaultNode('radiator', { x: 350, y: 50 });
  rad2.id = 'rad2';
  Object.assign(rad2.data, radiatorData(data2));

  const edges: PipeEdgeData[] = [
    { id: 'e1', source: 'src', target: 'pump', type: 'pipe', data: { innerDiameter: 20, length: 1 } },
    { id: 'e2', source: 'pump', target: 'tee', type: 'pipe', data: { innerDiameter: 20, length: 3 } },
    { id: 'e3', source: 'tee', target: 'rad1', type: 'pipe', data: { innerDiameter: 15, length: 4 } },
    { id: 'e4', source: 'tee', target: 'rad2', type: 'pipe', data: { innerDiameter: 15, length: 4 } },
  ] as PipeEdgeData[];

  return { nodes: [source, pump, tee, rad1, rad2] as HydraNode[], edges };
}

const solve = (nodes: HydraNode[], edges: PipeEdgeData[]) =>
  solveHydraulics(nodes, edges, new Map(), { supplyTemp: 70 });

describe('Engine – Ventil mit Differenzdruckregler', () => {
  it('meldet die Reglergrenze der Heizkörperdaten', () => {
    const { rad } = singleCircuit(25000);
    const d = rad.data as RadiatorData;
    expect(radiatorRegulatedFlow(d, 15)).toBeCloseTo(0.135, 9); // ΔT = 5 K → voll offen (135 l/h)
    expect(radiatorRegulatedFlow(d, 19)).toBeCloseTo(0.065, 9); // ΔT = 1 K (65 l/h)
    expect(radiatorRegulatedFlow(d, 21)).toBe(0);                               // Raum zu warm → zu
    // Heizkörper ohne Regler: keine Begrenzung
    const { rad: radN } = singleCircuit(25000, { valveType: RA_N.id });
    expect(radiatorRegulatedFlow(radN.data as RadiatorData, 15)).toBeUndefined();
  });

  it('begrenzt den Volumenstrom auf die Reglermenge', () => {
    const { nodes, edges, rad } = singleCircuit(25000, { roomStartTemp: 18 }); // ΔT = 2 K
    const d = rad.data as RadiatorData;
    const cap = radiatorRegulatedFlow(d, 18)!;
    const flow = solve(nodes, edges).radiatorFlows[0].flowM3h;
    expect(flow).toBeCloseTo(cap, 6);

    // Ohne Regler (RA-N) wäre der Durchfluss deutlich größer
    const { nodes: n2, edges: e2 } = singleCircuit(25000, { valveType: RA_N.id, roomStartTemp: 18 });
    expect(solve(n2, e2).radiatorFlows[0].flowM3h).toBeGreaterThan(cap * 1.2);
  });

  it('hält den Volumenstrom unabhängig vom verfügbaren Druck', () => {
    const flowAt = (p: number) => {
      const { nodes, edges } = singleCircuit(p, { roomStartTemp: 18 });
      return solve(nodes, edges).radiatorFlows[0].flowM3h;
    };
    const low = flowAt(25000);
    const high = flowAt(50000);
    expect(high).toBeCloseTo(low, 6);
    // Ohne Regler steigt der Durchfluss mit der Wurzel des Drucks
    const flowN = (p: number) => {
      const { nodes, edges } = singleCircuit(p, { valveType: RA_N.id, roomStartTemp: 18 });
      return solve(nodes, edges).radiatorFlows[0].flowM3h;
    };
    expect(flowN(50000)).toBeCloseTo(flowN(25000) * Math.SQRT2, 4);
  });

  it('baut den überschüssigen Druck im Regler ab', () => {
    const { nodes, edges, rad } = singleCircuit(25000, { roomStartTemp: 18 });
    const d = rad.data as RadiatorData;
    const flow = solve(nodes, edges).radiatorFlows[0];
    // Der verfügbare Druck ist deutlich größer als der Regeldruck (50 mbar) …
    expect(flow.availablePressurePa).toBeGreaterThan(10000);
    // … der Zweig führt aber genau die Reglermenge – der Rest wird im Regler
    // abgebaut (Massenbilanz des übrigen Netzes bleibt damit stimmig).
    const cap = radiatorRegulatedFlow(d, 18)!;
    expect(flow.flowM3h).toBeCloseTo(cap, 9);
  });

  it('bleibt in der Massenbilanz geschlossen (Verteiler und Gesamtstrom)', () => {
    // Ein geregelter (gedrosselter) und ein ungeregelter Zweig am selben Verteiler.
    const { nodes, edges } = twoRadiatorCircuit(30000,
      { roomStartTemp: 18 },                                            // RA-DV, ΔT = 2 K → begrenzt
      { valveType: RA_N.id, valvePreset: 4, roomStartTemp: 15 });        // RA-N, ΔT = 5 K → offen

    const h = solve(nodes, edges);
    expect(h.error).toBeUndefined();
    const r1 = h.radiatorFlows.find(f => f.nodeId === 'rad1')!;
    const r2 = h.radiatorFlows.find(f => f.nodeId === 'rad2')!;
    expect(r1.flowM3h).toBeCloseTo(0.110, 6); // Reglergrenze 2 K: 110 l/h
    expect(h.totalFlowM3h).toBeCloseTo(r1.flowM3h + r2.flowM3h, 6);
    expect(h.totalFlowM3h).toBeCloseTo(
      (h.edgeFlows.get('e2') ?? 0), 6);
    const qIn = ['e3', 'e4'].reduce((s, id) => s + (h.edgeFlows.get(id) ?? 0), 0);
    expect(qIn).toBeCloseTo(h.edgeFlows.get('e2') ?? 0, 6);
  });

  it('verschiebt Druck zum ungeregelten Nachbarzweig', () => {
    // Weil der geregelte Zweig weniger Wasser zieht, sinkt der Druckverlust der
    // gemeinsamen Zuleitung – am Nachbarheizkörper steht mehr Druck zur Verfügung.
    const { nodes, edges } = twoRadiatorCircuit(30000,
      { roomStartTemp: 18 }, { valveType: RA_N.id, valvePreset: 4, roomStartTemp: 15 });
    const dynamic = solve(nodes, edges);

    const { nodes: n2, edges: e2 } = twoRadiatorCircuit(30000,
      { valveType: RA_N.id, valvePreset: 8, roomStartTemp: 18 }, // gleicher kV-Wert, aber ohne Regler
      { valveType: RA_N.id, valvePreset: 4, roomStartTemp: 15 });
    const static_ = solve(n2, e2);

    const neighbour = (h: ReturnType<typeof solve>) => h.radiatorFlows.find(f => f.nodeId === 'rad2')!;
    expect(neighbour(dynamic).availablePressurePa).toBeGreaterThan(neighbour(static_).availablePressurePa);
    expect(neighbour(dynamic).flowM3h).toBeGreaterThan(neighbour(static_).flowM3h);
  });

  it('regelt nur, solange der Raum zu kalt ist', () => {
    // Raum über Sollwert → Ventil geschlossen, auch der Regler lässt nichts durch
    const { nodes, edges, rad } = singleCircuit(25000, { roomStartTemp: 22 });
    const d = rad.data as RadiatorData;
    expect(radiatorRegulatedFlow(d, 22)).toBe(0);
    expect(solve(nodes, edges).radiatorFlows[0].flowM3h).toBeLessThan(1e-6);
  });

  it('senkt die Gleichgewichtstemperatur (Durchfluss ist begrenzt)', () => {
    // Gleiche Voreinstellung, nur mit/ohne Regler: der begrenzte Durchfluss
    // liefert weniger Wärme, der Raum pendelt sich tiefer ein.
    const equilibrium = (valveType: string) => {
      const { nodes, edges, rad } = singleCircuit(25000, { valveType, roomStartTemp: 18 });
      const d = rad.data as RadiatorData;
      const flow = solve(nodes, edges).radiatorFlows[0];
      return radiatorEquilibriumTemp(d, 70, flow.availablePressurePa, -5, 50);
    };
    const withRegulator = equilibrium(RA_DV.id);
    const withoutRegulator = equilibrium(RA_N.id);
    expect(withRegulator).toBeLessThan(withoutRegulator);
    expect(withRegulator).toBeGreaterThan(10);
  });

  it('bleibt in der Simulation stabil und in der Wasserbilanz geschlossen', () => {
    // Netze mit geregeltem Ventil lösen je Zeitschritt mehrfach (Fixpunkt) –
    // der Test sichert ab, dass die Iteration weder hängt noch die Bilanz bricht.
    const params: GlobalParams = {
      outsideTemp: -12, simDuration: 6 * 3600, timeStep: 60, valveActuatorTime: 0,
      designSupplyTemp: 70, kvsMaxDpRadiator: 10000, kvsMaxFlowRadiator: 0.5,
      kvsMinSpread: 3, kvsDesignDeviationK: 2, externalHeatSources: [],
    };
    const { nodes, edges } = singleCircuit(30000, { roomStartTemp: 15, roomHeatLoss: 50 });
    const { result, error, balance } = runSimulation(nodes, edges, params);
    expect(error).toBeUndefined();
    expect(result.length).toBeGreaterThan(10);

    const cap = 0.90 * Math.sqrt(0.1); // ΔT ≤ 4 K ⇒ voll offen, mehr geht nie
    for (const p of result) {
      const rad = p.radiators[0];
      expect(rad.flowM3h).toBeLessThanOrEqual(cap + 1e-9);
      expect(Number.isFinite(rad.roomTemp)).toBe(true);
    }
    // Der Raum heizt auf (mit bleibender Regelabweichung), und die Wärmebilanz
    // des Raums bleibt geschlossen (kein Wärmegewinn durch die Begrenzung).
    const last = result[result.length - 1].radiators[0];
    expect(last.roomTemp).toBeGreaterThan(15.5);
    expect(last.roomTemp).toBeLessThan(21);
    expect(balance).toBeDefined();
    expect(balance!.radiatorHeatWh).toBeGreaterThan(0);
    expect(Math.abs(balance!.roomSideResidualWh) / balance!.radiatorHeatWh).toBeLessThan(0.02);
  });
});
