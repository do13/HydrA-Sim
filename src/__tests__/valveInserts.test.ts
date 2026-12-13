import { describe, it, expect } from 'vitest';
import {
  DEFAULT_VALVE_INSERT_ID, VALVE_INSERTS, getValveInsert,
  designValvePreset, valveFullOpenKvs, valveKvsAt, valveKvsRange,
  valvePresets, valveRelativeOpening, formatValveSetting,
} from '../utils/valveInserts';
import { createDefaultNode, type HydraNode, type PipeEdgeData, type RadiatorData, type GlobalParams } from '../types';
import { solveHydraulics, radiatorValveKv, radiatorValveOpening, radiatorEquilibriumTemp } from '../engine/hydraulics';
import { runSimulation } from '../engine/simulation';

const AV9 = getValveInsert(DEFAULT_VALVE_INSERT_ID)!;

/** kV-Werte des AV9 laut Aufgabenstellung. */
const AV9_2K = [0.05, 0.09, 0.14, 0.20, 0.26, 0.32, 0.43, 0.57, 0.67];
const AV9_1K = [0.05, 0.09, 0.13, 0.17, 0.21, 0.25, 0.29, 0.33, 0.36];

describe('Ventileinsatz-Datenbank', () => {
  it('enthält den AV9 mit 9 Voreinstellungen', () => {
    expect(VALVE_INSERTS.length).toBeGreaterThanOrEqual(1);
    expect(AV9).toBeDefined();
    expect(AV9.presetCount).toBe(9);
    expect(valvePresets(AV9)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(getValveInsert('gibt-es-nicht')).toBeUndefined();
    expect(getValveInsert(undefined)).toBeUndefined();
  });

  it('gibt die tabellierten kV-Werte exakt zurück', () => {
    AV9_2K.forEach((kv, i) => expect(valveKvsAt(AV9, i + 1, 2)).toBeCloseTo(kv, 9));
    AV9_1K.forEach((kv, i) => expect(valveKvsAt(AV9, i + 1, 1)).toBeCloseTo(kv, 9));
  });

  it('interpoliert zwischen den Regelabweichungen', () => {
    // 1,5 K liegt genau zwischen der 1-K- und der 2-K-Reihe
    AV9_1K.forEach((kv1, i) => {
      const expected = (kv1 + AV9_2K[i]) / 2;
      expect(valveKvsAt(AV9, i + 1, 1.5)).toBeCloseTo(expected, 9);
    });
  });

  it('interpoliert unterhalb 1 K linear gegen 0 (Ventil schließt)', () => {
    expect(valveKvsAt(AV9, 9, 0.5)).toBeCloseTo(AV9_1K[8] / 2, 9);
    expect(valveKvsAt(AV9, 9, 0.25)).toBeCloseTo(AV9_1K[8] / 4, 9);
    expect(valveKvsAt(AV9, 5, 0.1)).toBeCloseTo(AV9_1K[4] * 0.1, 9);
  });

  it('ist bei ΔT ≤ 0 geschlossen', () => {
    expect(valveKvsAt(AV9, 9, 0)).toBe(0);
    expect(valveKvsAt(AV9, 9, -2)).toBe(0);
    expect(valveRelativeOpening(AV9, 9, -2)).toBe(0);
  });

  it('ist ab der voll-offen-Regelabweichung konstant', () => {
    expect(valveKvsAt(AV9, 9, AV9.fullOpenDeviationK)).toBeCloseTo(1.2, 9);
    expect(valveKvsAt(AV9, 9, 6)).toBeCloseTo(1.2, 9);
    expect(valveRelativeOpening(AV9, 9, 4)).toBeCloseTo(1, 9);
    expect(valveRelativeOpening(AV9, 9, 8)).toBe(1);
  });

  it('leitet unbekannte voll-offen-Werte über das Reihenwiderstandsmodell ab', () => {
    expect(valveFullOpenKvs(AV9, 9)).toBeCloseTo(1.2, 9); // bekannter Anker

    // Modell-Invariante: der Differenzwiderstand zum Bezugspunkt (2 K) ist für
    // alle Voreinstellungen gleich (Voreinstellung und Thermostatspalt in Reihe)
    const r = (kv: number) => 1 / (kv * kv);
    const deltaR = (p: number) => r(valveFullOpenKvs(AV9, p)) - r(AV9_2K[p - 1]);
    for (let p = 1; p <= 9; p++) {
      expect(deltaR(p)).toBeCloseTo(deltaR(9), 6);
    }
    // …und monoton steigend
    for (let p = 2; p <= 9; p++) {
      expect(valveFullOpenKvs(AV9, p)).toBeGreaterThan(valveFullOpenKvs(AV9, p - 1));
    }
  });

  it('die Kurven „2 K" und „voll offen" laufen bei kleinen Voreinstellungen zusammen', () => {
    // Herstellerdiagramme zeigen: bei kleinen Voreinstellungen begrenzt die
    // Voreinstellbohrung, der weitere Hub bringt kaum noch kV-Gewinn; zu großen
    // Voreinstellungen hin fächert die voll-offen-Kurve auf.
    const growth = (p: number) => valveFullOpenKvs(AV9, p) / AV9_2K[p - 1];
    expect(growth(1)).toBeLessThan(1.02);
    expect(growth(2)).toBeLessThan(1.02);
    for (let p = 2; p <= 9; p++) {
      expect(growth(p)).toBeGreaterThanOrEqual(growth(p - 1));
    }
    expect(growth(9)).toBeCloseTo(1.2 / 0.67, 9);
    expect(growth(9)).toBeGreaterThan(1.5);
  });

  it('liefert die abgeleitete voll-offen-Reihe (Referenzwerte)', () => {
    const row = valvePresets(AV9).map(p => Number(valveFullOpenKvs(AV9, p).toFixed(3)));
    expect(row).toEqual([0.050, 0.091, 0.142, 0.206, 0.275, 0.349, 0.508, 0.805, 1.200]);
  });

  it('Gegenprobe: dasselbe Modell reproduziert die 1-K-Reihe aus der 2-K-Reihe', () => {
    // Beleg für die Modellannahme „voreinstellungsunabhängiger Differenzwiderstand":
    // angewandt auf die 1-K-Reihe müssen die Herstellerdaten herauskommen.
    const r = (kv: number) => 1 / (kv * kv);
    const deltaR = r(AV9_1K[8]) - r(AV9_2K[8]); // R_1K − R_2K an Voreinstellung 9
    AV9_2K.forEach((kv2, i) => {
      const predicted = 1 / Math.sqrt(r(kv2) + deltaR);
      expect(Math.abs(predicted - AV9_1K[i])).toBeLessThan(0.08 * AV9_1K[i] + 0.005);
    });
  });

  it('kV-Wert steigt mit Voreinstellung und mit der Regelabweichung', () => {
    for (const dev of [0.5, 1, 1.5, 2, 3, 4]) {
      for (let p = 2; p <= 9; p++) {
        expect(valveKvsAt(AV9, p, dev)).toBeGreaterThan(valveKvsAt(AV9, p - 1, dev));
      }
    }
    // Über der Regelabweichung monoton steigend; in der kleinsten
    // Voreinstellung ist die 1-K- und 2-K-Stützstelle konstruktionsbedingt
    // gleich groß (0,05), daher dort nur „nicht fallend".
    for (let p = 1; p <= 9; p++) {
      for (const dev of [0.5, 1, 1.5, 2, 3]) {
        expect(valveKvsAt(AV9, p, dev + 0.5)).toBeGreaterThanOrEqual(valveKvsAt(AV9, p, dev));
      }
    }
    expect(valveKvsAt(AV9, 9, 2.5)).toBeGreaterThan(valveKvsAt(AV9, 9, 1.5));
  });

  it('liefert den kV-Bereich der Voreinstellungen', () => {
    expect(valveKvsRange(AV9, 2).min).toBeCloseTo(0.05, 9);
    expect(valveKvsRange(AV9, 2).max).toBeCloseTo(0.67, 9);
    expect(valveKvsRange(AV9, 1).max).toBeCloseTo(0.36, 9);
  });

  it('wählt die kleinste ausreichende Voreinstellung', () => {
    expect(designValvePreset(AV9, 0.05, 2)).toBe(1);
    expect(designValvePreset(AV9, 0.02, 2)).toBe(1);
    expect(designValvePreset(AV9, 0.26, 2)).toBe(5);   // exakt getroffen
    expect(designValvePreset(AV9, 0.261, 2)).toBe(6);
    expect(designValvePreset(AV9, 0.67, 2)).toBe(9);
    expect(designValvePreset(AV9, 5, 2)).toBe(9);      // keine Stufe reicht → größte
    expect(designValvePreset(AV9, 0.30, 1)).toBe(8);   // 0,29 (Stufe 7) < 0,30 ≤ 0,33 (Stufe 8)
    expect(designValvePreset(AV9, 0.30, 2)).toBe(6);
  });

  it('führt den Standard-Einsatz und die Standard-Regeldifferenz', () => {
    expect(DEFAULT_VALVE_INSERT_ID).toBe('OventropAV9');
  });
});

// ── Engine-Anbindung ──────────────────────────────────────────────────────────

function radiatorData(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    label: 'HK Test', nominalPower: 1500, kVs: 0.4,
    valveType: DEFAULT_VALVE_INSERT_ID, valvePreset: 6,
    targetTemp: 20, proportionalBand: 2,
    roomStartTemp: 15, roomHeatCapacity: 200, roomHeatLoss: 50,
    ...overrides,
  };
}

function valveCircuit(overrides: Record<string, unknown> = {}, roomTemp = 18) {
  const source = createDefaultNode('source', { x: 0, y: 0 });
  source.id = 'src';
  (source.data as { supplyTemp: number }).supplyTemp = 70;

  const pump = createDefaultNode('pump', { x: 100, y: 0 });
  pump.id = 'pump';
  Object.assign(pump.data, { mode: 'constant-pressure', constantPressure: 15000, applyCurveLimit: false });

  const rad = createDefaultNode('radiator', { x: 300, y: 0 });
  rad.id = 'rad';
  Object.assign(rad.data, radiatorData({ roomStartTemp: roomTemp, ...overrides }));

  const edges: PipeEdgeData[] = [
    { id: 'e1', source: 'src', target: 'pump', type: 'pipe', data: { innerDiameter: 20, length: 1 } },
    { id: 'e2', source: 'pump', target: 'rad', type: 'pipe', data: { innerDiameter: 15, length: 3 } },
  ] as PipeEdgeData[];

  return { nodes: [source, pump, rad] as HydraNode[], edges, rad };
}

describe('Hydraulik mit Ventileinsatz', () => {
  it('setzt den Volumenstrom exakt nach der Einsatzkennlinie', () => {
    const { nodes, edges, rad } = valveCircuit({ valvePreset: 6 }, 18);
    const d = rad.data as RadiatorData;
    const result = solveHydraulics(nodes, edges, new Map(), { supplyTemp: 70 });
    expect(result.error).toBeUndefined();

    const flow = result.radiatorFlows[0];
    const expectedKv = valveKvsAt(AV9, 6, d.targetTemp - d.roomStartTemp); // ΔT = 2 K → 0,32
    expect(expectedKv).toBeCloseTo(0.32, 9);
    // Q = kV · √(Δp/1 bar)
    expect(flow.flowM3h).toBeCloseTo(expectedKv * Math.sqrt(flow.availablePressurePa / 1e5), 6);
  });

  it('größere Voreinstellung ⇒ mehr Durchfluss, kälterer Raum ⇒ mehr Durchfluss', () => {
    const flow = (overrides: Record<string, unknown>, roomTemp: number) => {
      const { nodes, edges } = valveCircuit(overrides, roomTemp);
      return solveHydraulics(nodes, edges, new Map(), { supplyTemp: 70 }).radiatorFlows[0].flowM3h;
    };
    expect(flow({ valvePreset: 9 }, 18)).toBeGreaterThan(flow({ valvePreset: 4 }, 18));
    expect(flow({ valvePreset: 6 }, 14)).toBeGreaterThan(flow({ valvePreset: 6 }, 18));
    // Raum auf Sollwert → Ventil zu (nur der numerische kV-Floor im Solver bleibt)
    expect(flow({ valvePreset: 6 }, 20)).toBeLessThan(1e-6);
  });

  it('Altdaten ohne Ventileinsatz bleiben beim linearen Hub', () => {
    const { nodes, edges, rad } = valveCircuit({ valveType: undefined, kVs: 0.4, proportionalBand: 2 }, 18);
    const d = rad.data as RadiatorData;
    const result = solveHydraulics(nodes, edges, new Map(), { supplyTemp: 70 });
    // ΔT = 2 K bei PB 2 K ⇒ voll geöffnet ⇒ kV = 0,4
    expect(radiatorValveKv(d, 18)).toBeCloseTo(0.4, 9);
    expect(radiatorValveOpening(d, 18)).toBe(1);
    const flow = result.radiatorFlows[0];
    expect(flow.flowM3h).toBeCloseTo(0.4 * Math.sqrt(flow.availablePressurePa / 1e5), 6);
  });
});

describe('Gleichgewichtstemperatur mit Ventileinsatz', () => {
  const OUTSIDE = -5;
  const HEAT_LOSS = 50; // W/K

  /** Gleichgewichtstemperatur im statischen Abgleich (Raum = roomTemp). */
  const equilibrium = (overrides: Record<string, unknown>, roomTemp: number) => {
    const { nodes, edges, rad } = valveCircuit(overrides, roomTemp);
    const flow = solveHydraulics(nodes, edges, new Map(), { supplyTemp: 70 }).radiatorFlows[0];
    const d = rad.data as RadiatorData;
    return {
      currentFlow: flow.flowM3h,
      tEq: radiatorEquilibriumTemp(d, 70, flow.availablePressurePa, OUTSIDE, HEAT_LOSS),
    };
  };

  it('fällt bei geschlossenem Ventil nicht auf die Außentemperatur', () => {
    // Raum genau auf Sollwert ⇒ das Ventil ist zu, statisch 0 W Heizleistung.
    // Kühlt der Raum ab, öffnet das Thermostat – die Gleichgewichtstemperatur
    // muss deshalb deutlich über der Außentemperatur liegen.
    const { currentFlow, tEq } = equilibrium({ valvePreset: 7 }, 20);
    expect(currentFlow).toBeLessThan(1e-6);
    expect(tEq).toBeGreaterThan(OUTSIDE + 10);
    expect(tEq).toBeLessThan(20);
    expect(tEq).toBeGreaterThan(17);
  });

  it('liegt umso näher am Sollwert, je größer die Voreinstellung ist', () => {
    const small = equilibrium({ valvePreset: 2 }, 20).tEq;
    const mid = equilibrium({ valvePreset: 5 }, 20).tEq;
    const large = equilibrium({ valvePreset: 9 }, 20).tEq;
    expect(mid).toBeGreaterThan(small);
    expect(large).toBeGreaterThan(mid);
    expect(large).toBeLessThan(20);
  });

  it('hängt nicht vom aktuellen Betriebspunkt ab', () => {
    // Die Gleichgewichtstemperatur beschreibt den stationären Zustand; ob der
    // Raum gerade kalt (Ventil offen) oder auf Sollwert (Ventil zu) steht,
    // ändert sie nur über den dann etwas anderen verfügbaren Druck.
    const cold = equilibrium({ valvePreset: 7 }, 15).tEq;
    const atSetpoint = equilibrium({ valvePreset: 7 }, 20).tEq;
    expect(Math.abs(cold - atSetpoint)).toBeLessThan(1);
  });

  it('ist ohne Wärmeabfluss oder ohne Druck nicht definiert', () => {
    const { rad } = valveCircuit({ valvePreset: 7 }, 20);
    const d = rad.data as RadiatorData;
    expect(radiatorEquilibriumTemp(d, 70, 14000, OUTSIDE, 0)).toBe(OUTSIDE);
    expect(radiatorEquilibriumTemp(d, 70, 0, OUTSIDE, HEAT_LOSS)).toBe(OUTSIDE);
  });
});

describe('Simulation mit Ventileinsatz', () => {
  const params: GlobalParams = {
    outsideTemp: -10, simDuration: 12 * 3600, timeStep: 60, valveActuatorTime: 0,
    designSupplyTemp: 70, kvsMaxDpRadiator: 10000, kvsMaxFlowRadiator: 0.5,
    kvsMinSpread: 3, kvsDesignDeviationK: 2, externalHeatSources: [],
  };

  it('bleibt mit einer Regelabweichung unter der Zieltemperatur stehen', () => {
    // Auslegung auf 2 K Regelabweichung ⇒ Raumtemperatur bleibt unter dem Sollwert
    const { nodes, edges } = valveCircuit({ valvePreset: 7 }, 15);
    const { result } = runSimulation(nodes, edges, params);
    const last = result[result.length - 1].radiators[0];
    expect(last.roomTemp).toBeLessThan(20);
    expect(20 - last.roomTemp).toBeGreaterThan(0.2);
    expect(20 - last.roomTemp).toBeLessThan(3);
  });

  it('kleinere Voreinstellung ⇒ größere bleibende Regelabweichung', () => {
    const endTemp = (preset: number) => {
      const { nodes, edges } = valveCircuit({ valvePreset: preset }, 15);
      const { result } = runSimulation(nodes, edges, params);
      return result[result.length - 1].radiators[0].roomTemp;
    };
    expect(endTemp(9)).toBeGreaterThan(endTemp(6));
    expect(endTemp(6)).toBeGreaterThan(endTemp(2));
  });

  it('das Ventil reagiert auf die gefühlte (träge) Raumtemperatur', () => {
    // Der Thermostatkopf folgt der Raumtemperatur verzögert. Solange er den
    // Raum noch als zu kalt „fühlt“, bleibt das Ventil weiter geöffnet, der Raum
    // heizt also stärker auf als ohne Trägheit (Überschwingen).
    const run = (valveActuatorTime: number) => {
      const { nodes, edges } = valveCircuit({ valvePreset: 7 }, 15);
      const { result } = runSimulation(nodes, edges, { ...params, valveActuatorTime });
      return result[Math.min(240, result.length - 1)].radiators[0].roomTemp; // nach 4 h
    };
    const withLag = run(3600);
    const withoutLag = run(0);
    expect(withLag).toBeGreaterThan(withoutLag + 0.05);
  });

  it('das Ventil schließt, wenn der Raum über dem Sollwert liegt', () => {
    // Starttemperatur über dem Sollwert → kein Durchfluss, Raum kühlt aus
    const { nodes, edges } = valveCircuit({ valvePreset: 9 }, 24);
    const { result } = runSimulation(nodes, edges, params);
    const first = result[0].radiators[0];
    expect(first.valvePos).toBe(0);
    expect(first.flowM3h).toBeLessThan(1e-6);
    expect(first.heatW).toBeLessThan(0.01);
    const last = result[result.length - 1].radiators[0];
    expect(last.roomTemp).toBeLessThan(24);
  });
});

describe('Stufenloser Verteiler mit Durchflussmesser', () => {
  const top = getValveInsert('VerteilerFlowmeter')!;
  it('interpoliert den kV-Wert zwischen den Stützstellen', () => {
    const a = valveKvsAt(top, 4, 4), b = valveKvsAt(top, 5, 4);
    expect(valveKvsAt(top, 4.5, 4)).toBeCloseTo((a + b) / 2, 9);
    expect(valveFullOpenKvs(top, 4.5)).toBeCloseTo((a + b) / 2, 9);
  });
  it('gestufte Einsätze runden weiterhin auf ganze Stufen', () => {
    const av9 = getValveInsert('OventropAV9')!;
    expect(valveKvsAt(av9, 4.4, 2)).toBe(valveKvsAt(av9, 4, 2));
  });
  it('legt eine Zwischenstellung aus, die den kV-Wert knapp erreicht', () => {
    const req = (valveKvsAt(top, 6, 4) + valveKvsAt(top, 7, 4)) / 2;
    const p = designValvePreset(top, req, 4);
    expect(p).toBeGreaterThan(6);
    expect(p).toBeLessThan(7);
    expect(valveKvsAt(top, p, 4)).toBeGreaterThanOrEqual(req);
    expect(valveKvsAt(top, p - 0.01, 4)).toBeLessThan(req);
  });
  it('zeigt den einzustellenden Durchfluss an', () => {
    expect(formatValveSetting(top, 5.3, 1.234)).toBe('1,23 l/min');
    expect(formatValveSetting(top, 5.3)).toBe('Stellung 5,30');
    expect(formatValveSetting(getValveInsert('OventropAV9')!, 4)).toBe('4');
  });
});

describe('Weinmann & Schanz ACT2 (Datenblatt 90 840 50)', () => {
  it('voll offen = Flowmeter Kv 1,2 in Reihe mit Rücklaufventil Kv 3', () => {
    const top = getValveInsert('VerteilerFlowmeter')!;
    expect(valveFullOpenKvs(top, top.presetCount)).toBeCloseTo(1 / Math.sqrt(1 / 1.2 ** 2 + 1 / 3 ** 2), 2);
  });
});
