/**
 * Auslegung der Ventilvoreinstellung („Zielauslegung").
 *
 * Der wirksame kV-Wert eines Thermostatventils ergibt sich aus Voreinstellung
 * **und** Regelabweichung. Deshalb wird die Voreinstellung für eine wählbare
 * **Auslegungs-Regeldifferenz** bestimmt: bei genau dieser Abweichung
 * (Raumtemperatur = Sollwert − ΔT_Auslegung) muss die gewählte Stufe den
 * Auslegungsvolumenstrom durchlassen. Im stationären Betrieb bleibt dann
 * ungefähr diese Regelabweichung stehen.
 *
 * Ablauf je Heizkörper:
 *  1. Wärmebedarf Q_req aus Raumverlust und Zieltemperatur,
 *  2. Auslegungsvolumenstrom mit der EN-442-Kennlinie bei der Auslegungs-
 *     Raumtemperatur (Bisektion),
 *  3. erforderlicher kV-Wert aus Q und verfügbarem Differenzdruck,
 *  4. Begrenzung durch die Auslegungsgrenzen (max. Δp, max. Volumenstrom,
 *     min. Spreizung) – wie bisher,
 *  5. Auswahl der kleinsten Voreinstellung, deren kV-Wert den Bedarf deckt.
 */

import type { HydraNode, PipeEdgeData, GlobalParams, RadiatorData, SourceData, BufferData } from '../types';
import { solveHydraulics, valveControlOf, emitterSeriesR, lockshieldR } from './hydraulics';
import { designHeatLoadW } from './thermodynamics';
import { groupRooms, syncRoomFields, heatShares, emitterCapacityW, type RoomIndex } from './rooms';
import { computeEmitterHeat } from './emitter';
import { isFloorHeating } from './floorHeating';
import {
  DEFAULT_DESIGN_DEVIATION_K, DEFAULT_VALVE_INSERT_ID, DEFAULT_FLOOR_VALVE_INSERT_ID,
  designValvePreset, getValveInsert, valveKvsAt, valveRegulatedFlowM3h, type ValveInsert,
} from '../utils/valveInserts';
import { getFitting, fittingKv, fittingMaxSetting, designFittingSetting } from '../utils/fittings';
import type { PipeData } from '../types';

export interface ValveDesignResult {
  nodeId: string;
  /** Wärmebedarf, für den ausgelegt wurde [W] (bei mehreren Heizflächen im Raum: deren Anteil). */
  designHeatW?: number;
  /** Gewählter Ventileinsatz. */
  valveType: string;
  /** Gewählte Voreinstellung (kleinste ausreichende Stufe). */
  valvePreset: number;
  /** Auslegungs-Regeldifferenz [K]. */
  designDeviationK: number;
  /** Raumtemperatur der Auslegung [°C]. */
  designRoomTemp: number;
  /** Erforderlicher kV-Wert bei der Auslegungs-Regeldifferenz [m³/h]. */
  requiredKv: number;
  /** kV-Wert, den die gewählte Voreinstellung dort liefert [m³/h]. */
  presetKv: number;
  /** Auslegungsvolumenstrom [m³/h]. */
  designFlowM3h: number;
  /** Volumenstrom-Begrenzung durch einen Differenzdruckregler [m³/h] (falls vorhanden). */
  regulatedFlowM3h?: number;
  /** Stufenloser Einsatz: am Durchflussmesser einzustellender Volumenstrom [l/min]. */
  flowSettingLpm?: number;
  /**
   * Eingestellte Rücklaufverschraubung [Umdrehungen] – nur, wenn sie den
   * Abgleich übernimmt (Thermostatventil ohne Voreinstellung).
   */
  lockshieldSetting?: number;
}

/** Auslegung eines Strangregulierventils. */
export interface BalancingDesignResult {
  edgeId: string;
  valveType: string;
  /** Einstellung [Umdrehungen]. */
  setting: number;
  /** kV-Wert bei dieser Einstellung [m³/h]. */
  kv: number;
  /** Soll-Volumenstrom = Summe der Auslegungsvolumenströme dahinter [m³/h]. */
  targetFlowM3h: number;
  /** Druckverlust am Ventil beim Soll-Volumenstrom [Pa]. */
  valveDpPa: number;
}

/** Vorlauftemperatur des statischen Abgleichs (Puffer → Quelle → Designwert). */
export function resolveSupplyTemp(nodes: HydraNode[], globalParams: GlobalParams): number {
  const buffer = nodes.find(n => n.type === 'buffer');
  const source = nodes.find(n => n.type === 'source');
  if (buffer) return (buffer.data as BufferData).bufferInitTemp;
  return (source?.data as SourceData)?.supplyTemp ?? globalParams.designSupplyTemp ?? 70;
}

/**
 * Raumtemperaturen im **Auslegungszustand** des Netzes: höchstens
 * Soll − Auslegungs-Regelabweichung. Die Thermostatventile sind damit auf
 * (mindestens) Auslegungsdurchfluss geöffnet, Stellantriebe (auf/zu) voll
 * offen. Grundlage für Auslegung und statischen Abgleich – mit den
 * Starttemperaturen wären bei Räumen auf Soll alle Ventile zu (0 l/h, 0 W).
 */
export function designStateRoomTemps(nodes: HydraNode[], globalParams: GlobalParams): Map<string, number> {
  const dev = globalParams.kvsDesignDeviationK ?? DEFAULT_DESIGN_DEVIATION_K;
  return new Map(nodes.filter(n => n.type === 'radiator').map(n => {
    const d = n.data as RadiatorData;
    return [n.id, Math.min(d.roomStartTemp, d.targetTemp - dev)];
  }));
}

/** Volumetrische Wärmekapazität des Wassers [J/(m³·K)] – wie in `thermodynamics`. */
const WATER_RHO_CP = 975 * 4180;

/**
 * Volumenstrom [m³/h], der eine Ziel-Wärmeleistung liefert (Bisektion).
 * Stationär: bei der Fußbodenheizung ist der Estrich im Gleichgewicht.
 */
function flowForHeat(heatTarget: number, T_VL: number, T_room: number, d: RadiatorData): number {
  if (heatTarget <= 0) return 0;
  let lo = 0, hi = 50;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (computeEmitterHeat(d, mid, T_VL, T_room).heatW < heatTarget) lo = mid; else hi = mid;
    if (hi - lo < 1e-6) break;
  }
  return (lo + hi) / 2;
}

/** Volumenstrom [m³/h], bei dem die Spreizung gerade `minSpread` beträgt (Bisektion). */
function flowForMinSpread(minSpread: number, T_VL: number, T_room: number, d: RadiatorData): number {
  const spread = (flow: number) => T_VL - computeEmitterHeat(d, flow, T_VL, T_room).returnTemp;
  if (spread(1e-4) <= minSpread) return 1e-4;
  let lo = 1e-4, hi = 50;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (spread(mid) > minSpread) lo = mid; else hi = mid;
    if (hi - lo < 1e-6) break;
  }
  return (lo + hi) / 2;
}

/** Raumtemperatur im Auslegungspunkt (Thermostatkopf: Soll − Regeldifferenz). */
function designRoomTemp(d: RadiatorData, designDeviationK: number): number {
  return valveControlOf(d) !== 'thermostat' ? d.targetTemp : d.targetTemp - designDeviationK;
}
function designMinSpread(d: RadiatorData, globalParams: GlobalParams): number {
  return isFloorHeating(d) ? (globalParams.kvsMinSpreadFloor ?? 5) : globalParams.kvsMinSpread;
}

/**
 * Wärmebedarf je Heizfläche [W] im Auslegungspunkt: Raumheizlast × Anteil.
 *
 * Mehrere Heizflächen eines Raums (gleicher Raumname) teilen sich die Last
 * nach ihrer Leistung bei Mindestspreizung – also bei dem größten Volumenstrom,
 * den die Auslegung zulässt. So arbeiten alle beim selben Anteil ihrer
 * Leistungsfähigkeit. `nodes` muss bereits mit `syncRoomFields` abgeglichen sein.
 */
export function emitterHeatRequirements(
  nodes: HydraNode[],
  globalParams: GlobalParams,
  supplyOf: (nodeId: string) => number,
  roomIndex: RoomIndex = groupRooms(nodes),
): Map<string, number> {
  const designDeviationK = globalParams.kvsDesignDeviationK ?? DEFAULT_DESIGN_DEVIATION_K;
  const nodeById = new Map(nodes.map(n => [n.id, n]));
  const dataOf = (id: string) => nodeById.get(id)!.data as RadiatorData;
  const heatReq = new Map<string, number>();
  for (const room of roomIndex.rooms) {
    const lead = room.lead;
    const Q_room = designHeatLoadW(lead.roomHeatLoss, lead.roomStartTemp, globalParams.outsideTemp);
    if (room.memberIds.length === 1) { heatReq.set(room.memberIds[0], Q_room); continue; }
    const shares = heatShares(room, dataOf, id => {
      const d = dataOf(id);
      const T_VL = supplyOf(id), T_room = designRoomTemp(d, designDeviationK);
      return emitterCapacityW(d, flowForMinSpread(designMinSpread(d, globalParams), T_VL, T_room, d), T_VL, T_room);
    });
    for (const [id, share] of shares) heatReq.set(id, Q_room * share);
  }
  return heatReq;
}

/**
 * Legt für jeden Heizkörper Ventileinsatz und Voreinstellung aus.
 *
 * Der verfügbare Differenzdruck am Heizkörper hängt selbst davon ab, wie weit
 * die Ventile voreingestellt (also gedrosselt) sind. Die Auslegung wird deshalb
 * ausgehend von **vollständig geöffneten** Ventilen so lange wiederholt, bis
 * sich die Voreinstellungen nicht mehr ändern (Fixpunkt). Ohne diese Iteration
 * würde jeder Klick auf „auslegen" das Ergebnis weiter verschieben.
 *
 * Heizkörper ohne verfügbaren Differenzdruck (oder ohne Wärmebedarf) werden
 * unverändert gelassen.
 */
export function designValvePresets(
  inputNodes: HydraNode[],
  edges: PipeEdgeData[],
  globalParams: GlobalParams,
): { results: ValveDesignResult[]; balancing: BalancingDesignResult[]; error?: string; converged: boolean } {
  // Heizflächen eines Raums: gleiche Raumdaten, die Heizlast wird aufgeteilt
  const nodes = syncRoomFields(inputNodes);
  const roomIndex = groupRooms(nodes);
  const radiatorNodes = nodes.filter(n => n.type === 'radiator');
  if (radiatorNodes.length === 0) return { results: [], balancing: [], converged: true };

  const supplyTemp = resolveSupplyTemp(nodes, globalParams);
  const { kvsMaxDpRadiator, kvsMaxFlowRadiator } = globalParams;
  // Das Netz wird im Auslegungszustand gerechnet: Räume höchstens bei
  // Soll − Regelabweichung, die Ventile also auf (mindestens) Auslegungs-
  // durchfluss geöffnet; Stellantriebe (auf/zu) sind dort voll offen. Mit den
  // Starttemperaturen wären die Ventile bei Räumen auf Soll geschlossen –
  // jeder Heizkörper sähe dann den vollen Pumpendruck ohne Leitungsverluste.
  const radiatorTemps = designStateRoomTemps(radiatorNodes, globalParams);
  const designDeviationK = globalParams.kvsDesignDeviationK ?? DEFAULT_DESIGN_DEVIATION_K;

  /** Auslegung für einen einzelnen Heizkörper bei gegebenem verfügbaren Δp. */
  // Thermostatkopf: Auslegung bei der Auslegungs-Regeldifferenz. Stellantrieb
  // (auf/zu) oder ungeregelt: das Ventil ist im Heizbetrieb voll offen, der
  // Raum soll den Sollwert erreichen.
  const roomAtDesignOf = (d: RadiatorData) => designRoomTemp(d, designDeviationK);
  const minSpreadOf = (d: RadiatorData) => designMinSpread(d, globalParams);

  /** Auslegung für einen einzelnen Heizkörper bei gegebenem verfügbaren Δp und Wärmebedarf. */
  const designOne = (node: HydraNode, dpAvail: number, insert: ValveInsert, T_VL: number, Q_req: number): ValveDesignResult | null => {
    const d = node.data as RadiatorData;
    if (dpAvail <= 0) return null;
    if (Q_req <= 0) return null;

    const switched = valveControlOf(d) !== 'thermostat';
    const deviationK = switched ? insert.fullOpenDeviationK : designDeviationK;
    const roomAtDesign = roomAtDesignOf(d);
    // Volumenstrom für den Wärmebedarf; mit Auslegungsspreizung mindestens
    // Q / (ρ·c·σ) – nur bei geregelten Ventilen (Thermostatkopf, Stellantrieb),
    // die einen Überschuss selbst abregeln. Ein dauerhaft offenes Ventil muss
    // über die Voreinstellung genau den Wärmebedarf freigeben, sonst überheizt
    // der Raum.
    const sigma = valveControlOf(d) === 'open' ? undefined : globalParams.designSpreadK;
    const flow_req = Math.max(
      flowForHeat(Q_req, T_VL, roomAtDesign, d),
      sigma && sigma > 0 ? (Q_req / (WATER_RHO_CP * sigma)) * 3600 : 0,
    );

    // Rücklaufverschraubung übernimmt den Abgleich, wenn das Thermostatventil
    // keine Voreinstellung hat: dann wird sie selbst ausgelegt und ist hier
    // nicht Teil des festen Reihenwiderstands.
    const ls = getFitting(d.lockshield?.type);
    const designLockshield = !!ls && ls.kind === 'lockshield' && insert.presetCount === 1;

    // Fußbodenheizung bzw. Rücklauf-Fußbodenheizung: Heizkreisrohr, RTB
    // (voll offen) und eine fest eingestellte Rücklaufverschraubung liegen in
    // Reihe zum Ventil und verbrauchen Druck.
    const loopR = emitterSeriesR(d, 1) - (designLockshield ? lockshieldR(d) : 0);
    const valveDp = (flow: number) => Math.max(1, dpAvail - loopR * (flow / 3600) ** 2);
    const kvFor = (flow: number) => flow / Math.sqrt(valveDp(flow) / 1e5);

    // Erforderlicher kV-Wert bei der Auslegungs-Regeldifferenz
    let kVs = kvFor(flow_req);

    // Untergrenze: Ventil-Δp darf kvsMaxDpRadiator nicht überschreiten.
    // Nicht bei Durchflussmessern (stufenlos): Dort wird der Volumenstrom
    // direkt eingestellt, ein Überschuss an Differenzdruck wird am Ventil
    // abgedrosselt – sonst gäbe die Stellung mehr frei als angezeigt.
    const kVs_min = insert.stepless ? 0 : flow_req / Math.sqrt(kvsMaxDpRadiator / 1e5);
    // Obergrenze aus maximalem Volumenstrom (voll geöffnet)
    const kVs_maxFlow = kvFor(kvsMaxFlowRadiator);
    // Obergrenze aus minimaler Spreizung (voll geöffnet)
    const minSpread = minSpreadOf(d);
    const flow_minSpread = flowForMinSpread(minSpread, T_VL, roomAtDesign, d);
    const kVs_maxSpread = kvFor(flow_minSpread);

    const kVs_max = Math.min(kVs_maxFlow, kVs_maxSpread);
    kVs = Math.max(kVs_min, Math.min(kVs, kVs_max));

    // Bei Ventilen mit Differenzdruckregler ist der freigegebene Volumenstrom
    // maßgebend – die Auswahl berücksichtigt deshalb den verfügbaren Druck
    // (am Ventil, also ohne den Verlust des Heizkreisrohrs).
    const valvePreset = designValvePreset(insert, kVs, deviationK, loopR > 0 ? valveDp(flow_req) : dpAvail);

    // Rücklaufverschraubung: 1/kV² addiert sich in Reihe →
    // kV_RL = 1 / √(1/kV_soll² − 1/kV_Ventil²)
    let lockshieldSetting: number | undefined;
    if (designLockshield && ls) {
      const kvIns = valveKvsAt(insert, valvePreset, deviationK);
      const inv = 1 / (kVs * kVs) - 1 / (kvIns * kvIns);
      lockshieldSetting = inv > 0 ? designFittingSetting(ls, 1 / Math.sqrt(inv)) : fittingMaxSetting(ls);
    }
    return {
      lockshieldSetting,
      designHeatW: Q_req,
      nodeId: node.id,
      valveType: insert.id,
      valvePreset,
      designDeviationK: deviationK,
      designRoomTemp: roomAtDesign,
      requiredKv: kVs,
      presetKv: valveKvsAt(insert, valvePreset, deviationK),
      designFlowM3h: flow_req,
      regulatedFlowM3h: valveRegulatedFlowM3h(insert, valvePreset, deviationK),
      // Durchflussmesser: Auslegungsvolumenstrom, begrenzt wie der kV-Wert
      flowSettingLpm: insert.stepless
        ? Math.round(Math.min(flow_req, flow_minSpread, kvsMaxFlowRadiator) * 1000 / 60 * 100) / 100
        : undefined,
    };
  };

  const insertOf = (node: HydraNode): ValveInsert | undefined =>
    getValveInsert((node.data as RadiatorData).valveType)
    ?? getValveInsert(isFloorHeating(node.data as RadiatorData) ? DEFAULT_FLOOR_VALVE_INSERT_ID : DEFAULT_VALVE_INSERT_ID);

  const applyPresets = (presets: Map<string, number>): HydraNode[] =>
    nodes.map(n => {
      const preset = presets.get(n.id);
      const insert = preset != null ? insertOf(n) : undefined;
      if (preset == null || !insert) return n;
      const d = n.data as RadiatorData;
      const ls = lockshieldSettings.get(n.id);
      const lockshield = ls != null && d.lockshield ? { ...d.lockshield, setting: ls } : d.lockshield;
      return { ...n, data: { ...n.data, valveType: insert.id, valvePreset: preset, lockshield } } as HydraNode;
    });

  // Strangregulierventile: Kanten mit bekanntem Ventiltyp
  const balancingEdges = edges.filter(e => getFitting((e.data as PipeData | undefined)?.balancingValve?.type)?.kind === 'balancing');
  const applyBalancing = (): PipeEdgeData[] =>
    balancingEdges.length === 0 ? edges : edges.map(e => {
      const st = balSettings.get(e.id);
      if (st == null) return e;
      const pd = e.data as PipeData;
      return { ...e, data: { ...pd, balancingValve: { ...pd.balancingValve!, setting: st } } } as PipeEdgeData;
    });

  // Start: alle Ventile vollständig geöffnet (größte Voreinstellung)
  const presets = new Map<string, number>(
    radiatorNodes.map(n => [n.id, insertOf(n)?.presetCount ?? 1])
  );
  // Rücklaufverschraubungen, die den Abgleich übernehmen, und Strangventile
  // starten ebenfalls voll offen.
  const lockshieldSettings = new Map<string, number>();
  for (const n of radiatorNodes) {
    const ls = getFitting((n.data as RadiatorData).lockshield?.type);
    if (ls?.kind === 'lockshield' && insertOf(n)?.presetCount === 1) lockshieldSettings.set(n.id, fittingMaxSetting(ls));
  }
  const balSettings = new Map<string, number>(
    balancingEdges.map(e => [e.id, fittingMaxSetting(getFitting((e.data as PipeData).balancingValve!.type)!)])
  );

  let results: ValveDesignResult[] = [];
  let balancing: BalancingDesignResult[] = [];
  const MAX_ITERATIONS = balancingEdges.length > 0 || lockshieldSettings.size > 0 ? 40 : 12;
  for (let iteration = 0; iteration < MAX_ITERATIONS; iteration++) {
    const hydraulics = solveHydraulics(applyPresets(presets), applyBalancing(), radiatorTemps, { supplyTemp });
    if (hydraulics.error) return { results: [], balancing: [], error: hydraulics.error, converged: false };

    // Hinter einem Mischer gilt dessen Soll-Vorlauftemperatur (höchstens der
    // Primärvorlauf): der Mischer regelt darauf. Der statische Wert taugt hier
    // nicht – sind die Kreise beim Auslegen gerade zu, fehlt ihm der Durchfluss.
    const mixerSupply = new Map((hydraulics.mixers ?? []).map(m => [m.nodeId, Math.min(m.targetTemp, m.primarySupplyTemp)]));
    const supplyOf = (id: string) => {
      const rf = hydraulics.radiatorFlows.find(r => r.nodeId === id);
      const mix = rf?.circuitId ? mixerSupply.get(rf.circuitId) : undefined;
      return mix ?? rf?.supplyTemp ?? supplyTemp;
    };
    // Wärmebedarf je Heizfläche: Raumheizlast × Anteil. Mehrere Heizflächen
    // eines Raums teilen sich die Last nach ihrer Leistung bei Mindestspreizung.
    const heatReq = emitterHeatRequirements(nodes, globalParams, supplyOf, roomIndex);

    results = [];
    for (const node of radiatorNodes) {
      const insert = insertOf(node);
      if (!insert) continue;
      const rf = hydraulics.radiatorFlows.find(r => r.nodeId === node.id);
      const dpAvail = rf?.availablePressurePa ?? 0;
      const r = designOne(node, dpAvail, insert, supplyOf(node.id), heatReq.get(node.id) ?? 0);
      if (r) results.push(r);
    }

    // Strangregulierventile: Soll-Volumenstrom = Summe der Auslegungs-
    // volumenströme der Heizkörper dahinter. Bei gleichem Differenzdruck am
    // Strangabgang wird der Ventilwiderstand um die Differenz zwischen dem
    // jetzigen und dem Soll-Widerstand des Strangs verändert.
    const designFlow = new Map(results.map(r => [r.nodeId, r.designFlowM3h]));
    const nextBal = new Map<string, number>();
    balancing = [];
    for (const e of balancingEdges) {
      const f = getFitting((e.data as PipeData).balancingValve!.type)!;
      const leaves = hydraulics.edgeLeaves?.get(e.id);
      const head = hydraulics.edgeHeads?.get(e.id);
      const qNow = hydraulics.edgeFlows.get(e.id) ?? 0;
      // nur Stränge, hinter denen ausschließlich ausgelegte Heizkörper liegen
      if (!leaves?.length || head === undefined || qNow <= 1e-9 || leaves.some(id => !designFlow.has(id))) continue;
      const qTarget = leaves.reduce((sum, id) => sum + designFlow.get(id)!, 0);
      if (qTarget <= 1e-9) continue;
      const cur = balSettings.get(e.id)!;
      const rOf = (kv: number) => 1e5 / (kv / 3600) ** 2;
      const rValveNow = rOf(fittingKv(f, cur));
      // Widerstände in Pa/(m³/s)² – Volumenströme daher in m³/s
      const rValveNew = rValveNow + head / (qTarget / 3600) ** 2 - head / (qNow / 3600) ** 2;
      const kvReq = rValveNew > 0 ? 3600 * Math.sqrt(1e5 / rValveNew) : Infinity;
      const setting = designFittingSetting(f, kvReq);
      nextBal.set(e.id, setting);
      const kv = fittingKv(f, setting);
      balancing.push({
        edgeId: e.id, valveType: f.id, setting, kv, targetFlowM3h: qTarget,
        valveDpPa: 1e5 * (qTarget / kv) ** 2,
      });
    }

    let changed = false;
    for (const r of results) {
      if (presets.get(r.nodeId) !== r.valvePreset) { presets.set(r.nodeId, r.valvePreset); changed = true; }
      if (r.lockshieldSetting !== undefined && lockshieldSettings.get(r.nodeId) !== r.lockshieldSetting) {
        lockshieldSettings.set(r.nodeId, r.lockshieldSetting); changed = true;
      }
    }
    for (const [id, st] of nextBal) {
      if (balSettings.get(id) !== st) { balSettings.set(id, st); changed = true; }
    }
    if (!changed) return { results, balancing, converged: true };
  }
  return { results, balancing, converged: false };
}
