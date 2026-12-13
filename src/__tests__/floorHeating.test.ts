import { describe, it, expect } from 'vitest';
import {
  computeFloorHeat, floorParams, FLOOR_DEFAULTS,
  milledPipeResistance, pipeScreedResistance, SCREED_LAMBDA, MILLED_COVER_LAMBDA,
} from '../engine/floorHeating';
import { computeEmitterHeat } from '../engine/emitter';
import { solveHydraulics, radiatorEquilibriumTemp, idealMixerFraction } from '../engine/hydraulics';
import { runSimulation } from '../engine/simulation';
import { designValvePresets } from '../engine/valveDesign';
import { DEFAULT_FLOOR_VALVE_INSERT_ID } from '../utils/valveInserts';
import type { GlobalParams, HydraNode, MixerData, PipeEdgeData, RadiatorData } from '../types';

// ── Fixtures ──────────────────────────────────────────────────────────────────

const floor = (o: Partial<RadiatorData> = {}): RadiatorData => ({
  label: 'FBH', emitterType: 'floor', nominalPower: 0, kVs: 0.6,
  targetTemp: 21, roomStartTemp: 20, roomHeatCapacity: 50, roomHeatLoss: 35,
  floorArea: 15, pipeSpacingCm: 15, floorCoveringR: 0.05, screedThicknessCm: 6.5,
  valveControl: 'open',
  ...o,
});

const mixer = (o: Partial<MixerData> = {}): MixerData => ({
  label: 'Mischer', targetTemp: 35, valveKvs: 2.5, actuatorTime: 120,
  pumpMode: 'constant-pressure', pumpPressure: 20000, pumpMaxHead: 4, pumpFlow: 0.6,
  ...o,
});

const params = (o: Partial<GlobalParams> = {}): GlobalParams => ({
  outsideTemp: -10, simDuration: 4 * 3600, timeStep: 60, valveActuatorTime: 0,
  designSupplyTemp: 70, kvsMaxDpRadiator: 10000, kvsMaxFlowRadiator: 0.5, kvsMinSpread: 10,
  externalHeatSources: [],
  ...o,
});

const pipe = (id: string, source: string, target: string, length = 5, d = 20): PipeEdgeData =>
  ({ id, source, target, type: 'pipe', data: { innerDiameter: d, length } }) as PipeEdgeData;

/** Quelle 70 °C → Pumpe → Verteiler → Heizkörper + Mischer (35 °C) → 2 FBH-Kreise. */
function mixedNet(floorOverrides: Partial<RadiatorData> = {}, mixerOverrides: Partial<MixerData> = {}) {
  const nodes = [
    { id: 'src', type: 'source', position: { x: 0, y: 0 }, data: { label: 'Q', supplyTemp: 70 } },
    { id: 'pump', type: 'pump', position: { x: 0, y: 0 },
      data: { label: 'P', mode: 'constant-pressure', constantPressure: 25000, constantFlow: 0.5, maxHead: 6, maxPower: 40 } },
    { id: 'tee', type: 'tee', position: { x: 0, y: 0 }, data: { label: 'T' } },
    { id: 'rad', type: 'radiator', position: { x: 0, y: 0 }, data: {
      label: 'HK', nominalPower: 1500, kVs: 0.3, targetTemp: 21, roomStartTemp: 20,
      roomHeatCapacity: 50, roomHeatLoss: 40, valveType: 'OventropAV9', valvePreset: 6,
    } as RadiatorData },
    { id: 'mix', type: 'mixer', position: { x: 0, y: 0 }, data: mixer(mixerOverrides) },
    { id: 'dist', type: 'tee', position: { x: 0, y: 0 }, data: { label: 'HKV' } },
    { id: 'f1', type: 'radiator', position: { x: 0, y: 0 }, data: floor({ label: 'Bad', ...floorOverrides }) },
    { id: 'f2', type: 'radiator', position: { x: 0, y: 0 }, data: floor({ label: 'Wohnen', floorArea: 25, roomHeatLoss: 50, ...floorOverrides }) },
  ] as HydraNode[];
  const edges = [
    pipe('e0', 'src', 'pump', 1),
    pipe('e1', 'pump', 'tee', 5),
    pipe('e2', 'tee', 'rad', 5, 15),
    pipe('e3', 'tee', 'mix', 5),
    pipe('e4', 'mix', 'dist', 2),
    pipe('e5', 'dist', 'f1', 1, 16),
    pipe('e6', 'dist', 'f2', 1, 16),
  ];
  return { nodes, edges };
}

/** Einzelner Kreis: Quelle → Pumpe → Verbraucher. */
function singleNet(data: RadiatorData, supplyTemp = 35, pressure = 20000) {
  return {
    nodes: [
      { id: 'src', type: 'source', position: { x: 0, y: 0 }, data: { label: 'Q', supplyTemp } },
      { id: 'pump', type: 'pump', position: { x: 0, y: 0 },
        data: { label: 'P', mode: 'constant-pressure', constantPressure: pressure, constantFlow: 0.5, maxHead: 6, maxPower: 40 } },
      { id: 'e', type: 'radiator', position: { x: 0, y: 0 }, data },
    ] as HydraNode[],
    edges: [pipe('e0', 'src', 'pump', 1), pipe('e1', 'pump', 'e', 5, 16)],
  };
}

// ── Wärmeübertragung (EN 1264, Zwei-Knoten-Modell) ────────────────────────────

describe('Fußbodenheizung – Wärmeabgabe', () => {
  it('liefert eine Wärmeübertragungskennzahl K_H in der Größenordnung der EN 1264', () => {
    const p = floorParams(floor());
    expect(p.kH).toBeGreaterThan(4);
    expect(p.kH).toBeLessThan(6);
    // engerer Verlegeabstand und dünnerer Belag übertragen besser
    expect(floorParams(floor({ pipeSpacingCm: 10 })).kH).toBeGreaterThan(p.kH);
    expect(floorParams(floor({ floorCoveringR: 0.15 })).kH).toBeLessThan(p.kH);
  });

  it('ist stationär ausgeglichen: Wasser- = Raumleistung, Energiebilanz am Wasser', () => {
    const r = computeFloorHeat(floor(), 0.15, 35, 20);
    expect(r.heatW).toBeGreaterThan(500);
    expect(r.heatW).toBeLessThan(1500);
    expect(r.roomHeatW).toBeCloseTo(r.heatW, 6);
    expect(r.returnTemp).toBeLessThan(35);
    expect(r.returnTemp).toBeGreaterThan(r.screedTemp);
    expect(r.screedTemp).toBeGreaterThan(20);
    const mcp = (0.15 / 3600) * 975 * 4180;
    expect(mcp * (35 - r.returnTemp)).toBeCloseTo(r.heatW, 6);
  });

  it('zeigt den Selbstregeleffekt: wärmerer Raum ⇒ deutlich weniger Leistung', () => {
    const at20 = computeFloorHeat(floor(), 0.15, 30, 20).roomHeatW;
    const at23 = computeFloorHeat(floor(), 0.15, 30, 23).roomHeatW;
    expect(at23 / at20).toBeLessThan(0.75);
  });

  it('liefert die Oberflächentemperatur', () => {
    const r = computeFloorHeat(floor(), 0.3, 45, 20);
    expect(r.surfaceTemp).toBeGreaterThan(20);
    expect(r.surfaceTemp).toBeCloseTo(20 + r.roomHeatW / (15 * 10.8), 9);
  });

  it('puffert mit vorgegebener Estrichtemperatur die Differenz zwischen Wasser und Raum', () => {
    const cold = computeFloorHeat(floor(), 0.15, 35, 20, 20);
    expect(cold.roomHeatW).toBeCloseTo(0, 9);  // kalter Estrich gibt nichts an den Raum ab
    expect(cold.heatW).toBeGreaterThan(0);     // nimmt aber Wärme aus dem Wasser auf
  });

  it('ändert für Heizkörper nichts (computeEmitterHeat = EN 442)', () => {
    const d = { label: 'R', nominalPower: 1500, kVs: 0.4, targetTemp: 21, roomStartTemp: 20,
      roomHeatCapacity: 50, roomHeatLoss: 50 } as RadiatorData;
    const r = computeEmitterHeat(d, 0.1, 70, 20);
    expect(r.roomHeatW).toBe(r.heatW);
    expect(r.screedTemp).toBeUndefined();
  });
});

// ── Hydraulik ─────────────────────────────────────────────────────────────────

describe('Fußbodenheizung – Hydraulik', () => {
  it('berücksichtigt den Druckverlust des Heizkreisrohrs (lange Rohrschlange)', () => {
    const short = singleNet(floor({ loopLengthM: 20 }));
    const long = singleNet(floor({ loopLengthM: 120 }));
    const t = new Map([['e', 20]]);
    const qShort = solveHydraulics(short.nodes, short.edges, t, { supplyTemp: 35 }).radiatorFlows[0].flowM3h;
    const qLong = solveHydraulics(long.nodes, long.edges, t, { supplyTemp: 35 }).radiatorFlows[0].flowM3h;
    expect(qLong).toBeLessThan(qShort * 0.8);
  });

  it('leitet die Rohrlänge aus Fläche und Verlegeabstand ab', () => {
    expect(floorParams(floor({ floorArea: 15, pipeSpacingCm: 15 })).loopLengthM)
      .toBeCloseTo(15 / 0.15 + 2 * FLOOR_DEFAULTS.supplyLineLengthM, 9);
  });

  it('liefert eine Gleichgewichtstemperatur (stationär, Estrich im Gleichgewicht)', () => {
    const d = floor();
    const T = radiatorEquilibriumTemp(d, 35, 20000, -10, d.roomHeatLoss);
    expect(T).toBeGreaterThan(15);
    expect(T).toBeLessThan(35);
  });

  it('auf/zu-Regelung: Gleichgewicht höchstens beim Sollwert', () => {
    const d = floor({ valveControl: 'on-off', targetTemp: 21 });
    const T = radiatorEquilibriumTemp(d, 45, 20000, -10, d.roomHeatLoss);
    expect(T).toBeLessThanOrEqual(21.05);
    expect(T).toBeGreaterThan(20.5);
  });
});

// ── Simulation: Trägheit, Thermostat ──────────────────────────────────────────

describe('Fußbodenheizung – Simulation', () => {
  it('heizt deutlich träger auf als ein Heizkörper', () => {
    const fbh = singleNet(floor({ roomStartTemp: 15, targetTemp: 21, valveControl: 'open' }), 35);
    const rad = singleNet({
      label: 'R', nominalPower: 2500, kVs: 0.4, targetTemp: 30, roomStartTemp: 15,
      roomHeatCapacity: 50, roomHeatLoss: 35, valveControl: 'open',
    } as RadiatorData, 55);
    const p = params({ simDuration: 3600 });
    const tFbh = runSimulation(fbh.nodes, fbh.edges, p).result.at(-1)!.radiators[0].roomTemp;
    const tRad = runSimulation(rad.nodes, rad.edges, p).result.at(-1)!.radiators[0].roomTemp;
    expect(tRad - 15).toBeGreaterThan(2 * (tFbh - 15));
  });

  it('lädt den Estrich auf und schließt die Energiebilanz', () => {
    const net = singleNet(floor({ roomStartTemp: 15, valveControl: 'open' }), 35);
    const { result, balance } = runSimulation(net.nodes, net.edges, params({ simDuration: 6 * 3600 }));
    const first = result[0].radiators[0];
    const last = result.at(-1)!.radiators[0];
    expect(first.screedTemp).toBeCloseTo(15, 6);
    expect(last.screedTemp!).toBeGreaterThan(20);
    expect(balance!.screedStorageWh).toBeGreaterThan(100);
    expect(Math.abs(balance!.roomSideResidualWh)).toBeLessThan(1e-6 * balance!.radiatorHeatWh + 1e-6);
  });

  it('Raumthermostat (auf/zu) hält den Raum im Schaltband', () => {
    // Leistungsreserve (offen ≈ 1400 W bei ≈ 775 W Verlust) ⇒ der Thermostat taktet
    const net = singleNet(floor({
      roomStartTemp: 21, screedStartTemp: 27, targetTemp: 21, roomHeatLoss: 25, valveControl: 'on-off',
      thermostatHysteresisK: 0.5, actuatorRunTime: 180,
    }), 45);
    const { result } = runSimulation(net.nodes, net.edges, params({ simDuration: 12 * 3600 }));
    const late = result.slice(Math.floor(result.length / 2)).map(p => p.radiators[0]);
    const temps = late.map(r => r.roomTemp);
    // Estrich ist träge: Unter-/Überschwingen über das Schaltband hinaus bleibt, aber begrenzt
    expect(Math.min(...temps)).toBeGreaterThan(19.5);
    expect(Math.max(...temps)).toBeLessThan(22.5);
    // der Stellantrieb schaltet tatsächlich (nicht dauerhaft offen/zu)
    const positions = late.map(r => r.valvePos);
    expect(Math.max(...positions)).toBeGreaterThan(0.9);
    expect(Math.min(...positions)).toBeLessThan(0.1);
  });

  it('Stellantrieb fährt mit seiner Laufzeit (kein Sprung)', () => {
    const net = singleNet(floor({ roomStartTemp: 22, targetTemp: 21, valveControl: 'on-off', actuatorRunTime: 300 }), 40);
    const { result } = runSimulation(net.nodes, net.edges, params({ simDuration: 4 * 3600, timeStep: 60 }));
    for (let i = 1; i < result.length; i++) {
      const step = Math.abs(result[i].radiators[0].valvePos - result[i - 1].radiators[0].valvePos);
      expect(step).toBeLessThanOrEqual(60 / 300 + 1e-9);
    }
  });
});

// ── Mischerkreis ──────────────────────────────────────────────────────────────

describe('Mischerkreis – statisch', () => {
  const temps = (nodes: HydraNode[]) => new Map(
    nodes.filter(n => n.type === 'radiator').map(n => [n.id, (n.data as RadiatorData).roomStartTemp]));

  it('regelt die Vorlauftemperatur auf den Sollwert', () => {
    const { nodes, edges } = mixedNet();
    const h = solveHydraulics(nodes, edges, temps(nodes), { supplyTemp: 70 });
    expect(h.error).toBeUndefined();
    const m = h.mixers![0];
    expect(m.supplyTemp).toBeCloseTo(35, 1);
    expect(m.primaryFlowM3h).toBeLessThan(m.secondaryFlowM3h);
    expect(m.primaryFlowM3h).toBeGreaterThan(0);
    // FBH-Kreise sehen die Mischtemperatur, der Heizkörper den Primärvorlauf
    const f1 = h.radiatorFlows.find(f => f.nodeId === 'f1')!;
    const rad = h.radiatorFlows.find(f => f.nodeId === 'rad')!;
    expect(f1.supplyTemp).toBeCloseTo(m.supplyTemp, 9);
    expect(f1.circuitId).toBe('mix');
    expect(rad.supplyTemp).toBe(70);
    expect(rad.circuitId).toBeUndefined();
  });

  it('erhält Masse und Energie am Mischer', () => {
    const { nodes, edges } = mixedNet();
    const h = solveHydraulics(nodes, edges, temps(nodes), { supplyTemp: 70 });
    const m = h.mixers![0];
    const secondary = h.radiatorFlows.filter(f => f.circuitId === 'mix');
    const qSec = secondary.reduce((s, f) => s + f.flowM3h, 0);
    expect(qSec).toBeCloseTo(m.secondaryFlowM3h, 6);
    // Primärkreis: Pumpe = Heizkörper + Mischer-Primärstrom
    const rad = h.radiatorFlows.find(f => f.nodeId === 'rad')!;
    expect(h.totalFlowM3h).toBeCloseTo(rad.flowM3h + m.primaryFlowM3h, 6);
    // Primär entnommene = sekundär abgegebene Leistung
    const qPrim = (m.primaryFlowM3h / 3600) * 975 * 4180 * (m.primarySupplyTemp - m.returnTemp);
    const qEmit = secondary.reduce((s, f) => s + (f.heatW ?? 0), 0);
    expect(qPrim).toBeCloseTo(qEmit, -1);
    // Primärrücklauf des Mischers = Sekundärrücklauf
    expect(h.radiatorFlows.find(f => f.nodeId === 'mix')!.returnTemp).toBeCloseTo(m.returnTemp, 9);
  });

  it('öffnet voll, wenn der Primärvorlauf unter dem Sollwert liegt', () => {
    expect(idealMixerFraction(30, 35, 25)).toBe(1);
    expect(idealMixerFraction(70, 35, 30)).toBeCloseTo(5 / 40, 9);
    expect(idealMixerFraction(70, 35, 36)).toBe(0);
  });

  it('Pumpe im Modus konstanter Volumenstrom', () => {
    const { nodes, edges } = mixedNet({}, { pumpMode: 'constant-flow', pumpFlow: 0.4 });
    const h = solveHydraulics(nodes, edges, temps(nodes), { supplyTemp: 70 });
    expect(h.mixers![0].secondaryFlowM3h).toBeCloseTo(0.4, 9);
  });
});

describe('Mischerkreis – Simulation', () => {
  it('hält den Sollwert und schließt die Wasserbilanz', () => {
    const { nodes, edges } = mixedNet({ roomStartTemp: 18 });
    const { result, balance, error } = runSimulation(nodes, edges, params({ simDuration: 3 * 3600 }));
    expect(error).toBeUndefined();
    const last = result.at(-1)!;
    expect(last.mixers![0].supplyTemp).toBeGreaterThan(33);
    expect(last.mixers![0].supplyTemp).toBeLessThan(37);
    const fbh = last.radiators.find(r => r.nodeId === 'f1')!;
    expect(fbh.supplyTemp).toBeCloseTo(last.mixers![0].supplyTemp, 9);
    // Raumseite exakt; Wasserseite hat keinen Erzeuger (Quelle mit fester Temperatur)
    expect(Math.abs(balance!.roomSideResidualWh)).toBeLessThan(1e-6 * balance!.radiatorHeatWh + 1e-6);
  });

  it('Mischer-Stellmotor fährt mit seiner Laufzeit', () => {
    const { nodes, edges } = mixedNet({}, { actuatorTime: 600 });
    const { result } = runSimulation(nodes, edges, params({ simDuration: 3600, timeStep: 30 }));
    for (let i = 1; i < result.length; i++) {
      const step = Math.abs(result[i].mixers![0].valvePos - result[i - 1].mixers![0].valvePos);
      expect(step).toBeLessThanOrEqual(30 / 600 + 1e-9);
    }
  });
});

// ── Auslegung ─────────────────────────────────────────────────────────────────

describe('Fußbodenheizung – Auslegung der Voreinstellung', () => {
  it('weist das Verteilerventil zu und deckt die Heizlast mit Mischtemperatur', () => {
    // 25 W/K · 30 K = 750 W auf 15 m² (50 W/m²) – mit 35 °C Vorlauf erreichbar
    const { nodes, edges } = mixedNet({ valveControl: 'on-off', roomHeatLoss: 25 });
    const { results, error } = designValvePresets(nodes, edges, params({ kvsMinSpread: 10, kvsMinSpreadFloor: 5 }));
    expect(error).toBeUndefined();
    const f1 = results.find(r => r.nodeId === 'f1')!;
    expect(f1.valveType).toBe(DEFAULT_FLOOR_VALVE_INSERT_ID);
    expect(f1.designRoomTemp).toBe(21);   // auf/zu: Auslegung beim Sollwert
    expect(f1.designFlowM3h).toBeGreaterThan(0.02);
    expect(f1.designFlowM3h).toBeLessThan(0.5);
    const rad = results.find(r => r.nodeId === 'rad')!;
    expect(rad.valveType).toBe('OventropAV9');
  });
});

// ── Beispielprojekt ───────────────────────────────────────────────────────────

describe('Beispielprojekt „Fußbodenheizung mit Mischerkreis"', async () => {
  const ex = (await import('../../examples/fussbodenheizung_mischer.json')).default as unknown as {
    nodes: HydraNode[]; edges: PipeEdgeData[]; globalParams: GlobalParams;
  };
  const { discoverTopology } = await import('../engine/topology');

  it('ist ohne Topologie-Warnungen verdrahtet', () => {
    expect(discoverTopology(ex.nodes, ex.edges).warnings).toEqual([]);
  });

  it('simuliert mit Mischtemperatur am Sollwert und geschlossener Raumbilanz', () => {
    const { result, balance, error } = runSimulation(ex.nodes, ex.edges, ex.globalParams);
    expect(error).toBeUndefined();
    const last = result.at(-1)!;
    expect(last.mixers![0].supplyTemp).toBeCloseTo(35, 0);
    expect(balance!.screedStorageWh).toBeGreaterThan(0);
    expect(Math.abs(balance!.roomSideResidualWh)).toBeLessThan(1e-6);
  });
});

// ── Fräsystem ─────────────────────────────────────────────────────────────────

describe('Fußbodenheizung – Fräsystem', () => {
  const milled = (o: Partial<RadiatorData> = {}) =>
    floor({ floorSystem: 'milled', pipeCoverMm: 4.5, floorCoveringR: 0.01, screedThicknessCm: 5, ...o });

  it('ist mit Nassestrich-Überdeckung gleichwertig zum Nassestrich (Konsistenz)', () => {
    // 45 mm Estrich (λ 1,2) entsprechen 33,75 mm Verguss (λ 0,9)
    const equivCoverMm = 45 * MILLED_COVER_LAMBDA / SCREED_LAMBDA;
    for (const va of [10, 15, 20]) {
      expect(milledPipeResistance(va, equivCoverMm)).toBeCloseTo(pipeScreedResistance(va), 12);
    }
  });

  it('überträgt bei dünner Überdeckung deutlich besser (K_H +20 … 30 %)', () => {
    const wet = floorParams(floor({ floorCoveringR: 0.01 })).kH;
    const fr = floorParams(milled()).kH;
    expect(fr / wet).toBeGreaterThan(1.2);
    expect(fr / wet).toBeLessThan(1.3);
  });

  it('ist stationär ausgeglichen (nichts fließt in den Estrich)', () => {
    const r = computeFloorHeat(milled(), 0.12, 32, 20);
    expect(r.roomHeatW).toBeCloseTo(r.heatW, 6);
    expect(r.screedTemp).toBeCloseTo(r.pipePlaneTemp!, 9);
  });

  it('gibt mit kaltem Estrich trotzdem sofort Wärme an den Raum ab (anders als Nassestrich)', () => {
    const fr = computeFloorHeat(milled(), 0.12, 32, 20, 20);
    const wet = computeFloorHeat(floor({ floorCoveringR: 0.01, screedThicknessCm: 5 }), 0.12, 32, 20, 20);
    expect(wet.roomHeatW).toBeCloseTo(0, 9);
    expect(fr.roomHeatW).toBeGreaterThan(100);
    expect(fr.heatW).toBeGreaterThan(fr.roomHeatW); // Rest lädt den Estrich
  });

  it('heizt schneller auf als Nassestrich und schließt die Energiebilanz', () => {
    const p = params({ simDuration: 2 * 3600 });
    const run = (d: RadiatorData) => runSimulation(singleNet(d, 35).nodes, singleNet(d, 35).edges, p);
    const base = { roomStartTemp: 16, screedStartTemp: 16, valveControl: 'open' as const, screedThicknessCm: 5, floorCoveringR: 0.01 };
    const fr = run(milled(base));
    const wet = run(floor(base));
    const rise = (r: typeof fr) => r.result.at(-1)!.radiators[0].roomTemp - 16;
    expect(rise(fr)).toBeGreaterThan(1.3 * rise(wet));
    expect(Math.abs(fr.balance!.roomSideResidualWh)).toBeLessThan(1e-6 * fr.balance!.radiatorHeatWh + 1e-6);
    expect(fr.balance!.screedStorageWh).toBeGreaterThan(0);
  });
});

// ── Rücklauf-Fußbodenheizung (gleicher Raum, hinter dem Heizkörper) ───────────

describe('Rücklauf-Fußbodenheizung', () => {
  const bath = (o: Partial<RadiatorData> = {}, rf: Partial<NonNullable<RadiatorData['returnFloor']>> = {}): RadiatorData => ({
    label: 'Bad', nominalPower: 800, kVs: 0.6, targetTemp: 24,
    roomStartTemp: 20, roomHeatCapacity: 100, roomHeatLoss: 20,
    valveType: 'OventropAV9', valvePreset: 6,
    returnFloor: { floorArea: 4, pipeSpacingCm: 10, floorCoveringR: 0.01, screedThicknessCm: 5, ...rf },
    ...o,
  });

  it('versorgt die Fläche mit dem Heizkörperrücklauf und addiert beide Leistungen', () => {
    const d = bath();
    const flow = 0.03;
    const combined = computeEmitterHeat(d, flow, 55, 20);
    const radOnly = computeEmitterHeat({ ...d, returnFloor: undefined }, flow, 55, 20);
    expect(combined.radiatorReturnTemp).toBeCloseTo(radOnly.returnTemp, 9);
    expect(combined.radiatorHeatW).toBeCloseTo(radOnly.heatW, 9);
    expect(combined.returnTemp).toBeLessThan(radOnly.returnTemp);
    expect(combined.heatW).toBeGreaterThan(radOnly.heatW);
    // Energiebilanz am Wasser über beide Flächen (ṁ·cp aus dem Heizkörper allein)
    const mcp = radOnly.heatW / (55 - radOnly.returnTemp);
    // (EN-442-Rücklauf ist iterativ bestimmt: relative Toleranz)
    expect(Math.abs(combined.heatW / (mcp * (55 - combined.returnTemp)) - 1)).toBeLessThan(1e-3);
    // stationär: alles geht an den Raum
    expect(combined.roomHeatW).toBeCloseTo(combined.heatW, 6);
  });

  it('erhöht den Widerstand des Zweigs (Heizkreisrohr in Reihe)', () => {
    const run = (d: RadiatorData) => {
      const net = singleNet(d, 55);
      return solveHydraulics(net.nodes, net.edges, new Map([['e', 20]]), { supplyTemp: 55 }).radiatorFlows[0];
    };
    const without = run({ ...bath(), returnFloor: undefined });
    const withRf = run(bath({}, { loopLengthM: 60 }));
    expect(withRf.flowM3h).toBeLessThan(without.flowM3h);
    expect(withRf.radiatorReturnTemp).toBeDefined();
    expect(withRf.returnTemp!).toBeLessThan(withRf.radiatorReturnTemp!);
  });

  it('RTB begrenzt statisch die Rücklauftemperatur der Fläche', () => {
    const rtb = { enabled: true, setpoint: 30, pBandK: 2, kvs: 1, sensorTimeS: 120 };
    const net = singleNet(bath({}, { rtb }), 55);
    const r = solveHydraulics(net.nodes, net.edges, new Map([['e', 20]]), { supplyTemp: 55 }).radiatorFlows[0];
    const netFree = singleNet(bath(), 55);
    const free = solveHydraulics(netFree.nodes, netFree.edges, new Map([['e', 20]]), { supplyTemp: 55 }).radiatorFlows[0];
    expect(free.returnTemp!).toBeGreaterThan(31);           // ohne RTB zu warm
    expect(r.rtbPos!).toBeGreaterThan(0);
    expect(r.rtbPos!).toBeLessThan(1);
    expect(r.returnTemp!).toBeLessThanOrEqual(rtb.setpoint + rtb.pBandK / 2 + 1e-6);
    expect(r.returnTemp!).toBeGreaterThan(rtb.setpoint - rtb.pBandK / 2 - 1e-6);
    // Konsistenz: Stellung passt zur Rücklauftemperatur
    expect(r.rtbPos!).toBeCloseTo(0.5 + (rtb.setpoint - r.returnTemp!) / rtb.pBandK, 3);
    expect(r.flowM3h).toBeLessThan(free.flowM3h);
  });

  it('wird indirekt über das Heizkörperthermostat geregelt (Simulation, Bilanz geschlossen)', () => {
    const d = bath({ roomStartTemp: 18 }, { screedStartTemp: 18 });
    const net = singleNet(d, 55);
    const sim = runSimulation(net.nodes, net.edges, params({ simDuration: 12 * 3600 }));
    const last = sim.result.at(-1)!.radiators[0];
    // Raum erreicht den Sollwert, das Thermostat drosselt beide Flächen
    expect(last.roomTemp).toBeGreaterThan(23);
    expect(last.roomTemp).toBeLessThan(25);
    expect(last.screedTemp!).toBeGreaterThan(18);
    expect(last.radiatorReturnTemp!).toBeGreaterThan(last.returnTemp);
    const b = sim.balance!;
    expect(b.screedStorageWh).toBeGreaterThan(0);
    expect(Math.abs(b.roomSideResidualWh)).toBeLessThan(1e-6 * b.radiatorHeatWh + 1e-6);
  });

  it('RTB hält in der Simulation den Flächenrücklauf im Proportionalbereich – ohne zu schwingen', () => {
    // Sensorträgheit = Zeitschritt: die frühere explizite Rückkopplung schwang hier
    const rtb = { enabled: true, setpoint: 28, pBandK: 2, kvs: 1, sensorTimeS: 60 };
    const d = bath({ nominalPower: 1500, roomStartTemp: 18, targetTemp: 30, roomHeatLoss: 25 }, { rtb, screedStartTemp: 18 });
    const net = singleNet(d, 55);
    const sim = runSimulation(net.nodes, net.edges, params({ simDuration: 6 * 3600 }));
    const late = sim.result.slice(-120).map(p => p.radiators[0]);
    for (const r of late) {
      expect(r.returnTemp).toBeLessThanOrEqual(rtb.setpoint + rtb.pBandK / 2 + 0.05);
      expect(r.returnTemp).toBeGreaterThan(rtb.setpoint - rtb.pBandK / 2);
      expect(r.rtbPos!).toBeLessThan(1);
    }
    for (let i = 1; i < late.length; i++) {
      expect(Math.abs(late[i].rtbPos! - late[i - 1].rtbPos!)).toBeLessThan(0.01);
    }
    // Der RTB drosselt den ganzen Strang – auch den Heizkörper
    const free = runSimulation(...Object.values(singleNet(bath({ nominalPower: 1500, roomStartTemp: 18, targetTemp: 30, roomHeatLoss: 25 }, { screedStartTemp: 18 }), 55)) as [HydraNode[], PipeEdgeData[]], params({ simDuration: 6 * 3600 }));
    expect(sim.result.at(-1)!.radiators[0].roomTemp).toBeLessThan(free.result.at(-1)!.radiators[0].roomTemp);
  });
});

describe('Mischerkreis ohne Bedarf (statischer Abgleich)', () => {
  /** Alle Räume auf Soll: Thermostat- und Stellantriebsventile zu. */
  const closedNet = () => mixedNet(
    { valveControl: 'on-off', roomStartTemp: 21, valveType: DEFAULT_FLOOR_VALVE_INSERT_ID, valvePreset: 4 },
  );
  const temps = (nodes: HydraNode[]) => new Map(
    nodes.filter(n => n.type === 'radiator').map(n => [n.id, (n.data as RadiatorData).roomStartTemp]));
  const atSetpoint = (nodes: HydraNode[]) => nodes.map(n => n.id === 'rad'
    ? { ...n, data: { ...n.data, roomStartTemp: 21 } } as HydraNode : n);

  it('Pumpe fördert nicht in den geschlossenen Mischerzweig (Massenbilanz)', () => {
    const { nodes, edges } = closedNet();
    const all = atSetpoint(nodes);
    const h = solveHydraulics(all, edges, temps(all), { supplyTemp: 70 });
    expect(h.error).toBeUndefined();
    expect(h.mixers![0].primaryFlowM3h).toBeLessThan(1e-6);
    const branches = h.radiatorFlows.filter(f => !f.circuitId).reduce((s, f) => s + f.flowM3h, 0);
    expect(h.totalFlowM3h).toBeCloseTo(branches, 6);
    expect(h.totalFlowM3h).toBeLessThan(0.01);
  });

  it('Vorlauf hinter dem Mischer = Sollwert, auch ohne Durchfluss', () => {
    const { nodes, edges } = closedNet();
    const h = solveHydraulics(nodes, edges, temps(nodes), { supplyTemp: 70 });
    expect(h.mixers![0].supplyTemp).toBe(35);
    expect(h.radiatorFlows.find(f => f.nodeId === 'f1')!.supplyTemp).toBe(35);
  });

  it('Auslegung der Kreise hinter dem Mischer mit dessen Sollwert', () => {
    const { nodes, edges } = closedNet();
    const r = designValvePresets(nodes, edges, params({ kvsMinSpreadFloor: 5 }));
    const f2 = r.results.find(x => x.nodeId === 'f2')!;
    // endlicher, plausibler Auslegungsvolumenstrom (nicht die Suchgrenze)
    expect(f2.designFlowM3h).toBeGreaterThan(0.01);
    expect(f2.designFlowM3h).toBeLessThan(1);
  });
});
