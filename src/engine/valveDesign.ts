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
import { solveHydraulics } from './hydraulics';
import { computeRadiatorHeat, designHeatLoadW } from './thermodynamics';
import {
  DEFAULT_DESIGN_DEVIATION_K, DEFAULT_VALVE_INSERT_ID,
  designValvePreset, getValveInsert, valveKvsAt, valveRegulatedFlowM3h, type ValveInsert,
} from '../utils/valveInserts';

export interface ValveDesignResult {
  nodeId: string;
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
}

/** Vorlauftemperatur des statischen Abgleichs (Puffer → Quelle → Designwert). */
export function resolveSupplyTemp(nodes: HydraNode[], globalParams: GlobalParams): number {
  const buffer = nodes.find(n => n.type === 'buffer');
  const source = nodes.find(n => n.type === 'source');
  if (buffer) return (buffer.data as BufferData).bufferInitTemp;
  return (source?.data as SourceData)?.supplyTemp ?? globalParams.designSupplyTemp ?? 70;
}

/** Volumenstrom [m³/h], der eine Ziel-Wärmeleistung liefert (Bisektion). */
function flowForHeat(heatTarget: number, T_VL: number, T_room: number, P_nom: number, exponent?: number): number {
  if (heatTarget <= 0) return 0;
  let lo = 0, hi = 50;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (computeRadiatorHeat(mid, T_VL, T_room, P_nom, exponent).heatW < heatTarget) lo = mid; else hi = mid;
    if (hi - lo < 1e-6) break;
  }
  return (lo + hi) / 2;
}

/** Volumenstrom [m³/h], bei dem die Spreizung gerade `minSpread` beträgt (Bisektion). */
function flowForMinSpread(minSpread: number, T_VL: number, T_room: number, P_nom: number, exponent?: number): number {
  const spread = (flow: number) => T_VL - computeRadiatorHeat(flow, T_VL, T_room, P_nom, exponent).returnTemp;
  if (spread(1e-4) <= minSpread) return 1e-4;
  let lo = 1e-4, hi = 50;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (spread(mid) > minSpread) lo = mid; else hi = mid;
    if (hi - lo < 1e-6) break;
  }
  return (lo + hi) / 2;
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
  nodes: HydraNode[],
  edges: PipeEdgeData[],
  globalParams: GlobalParams,
): { results: ValveDesignResult[]; error?: string; converged: boolean } {
  const radiatorNodes = nodes.filter(n => n.type === 'radiator');
  if (radiatorNodes.length === 0) return { results: [], converged: true };

  const supplyTemp = resolveSupplyTemp(nodes, globalParams);
  const radiatorTemps = new Map(
    radiatorNodes.map(n => [n.id, (n.data as RadiatorData).roomStartTemp])
  );
  const { kvsMaxDpRadiator, kvsMaxFlowRadiator, kvsMinSpread } = globalParams;
  const designDeviationK = globalParams.kvsDesignDeviationK ?? DEFAULT_DESIGN_DEVIATION_K;

  /** Auslegung für einen einzelnen Heizkörper bei gegebenem verfügbaren Δp. */
  const designOne = (node: HydraNode, dpAvail: number, insert: ValveInsert): ValveDesignResult | null => {
    const d = node.data as RadiatorData;
    if (dpAvail <= 0) return null;

    const Q_req = designHeatLoadW(d.roomHeatLoss, d.roomStartTemp, globalParams.outsideTemp);
    if (Q_req <= 0) return null;

    const roomAtDesign = d.targetTemp - designDeviationK;
    const flow_req = flowForHeat(Q_req, supplyTemp, roomAtDesign, d.nominalPower, d.exponent as number | undefined);
    const sqrtDp = Math.sqrt(dpAvail / 1e5); // sqrt(dp [bar])

    // Erforderlicher kV-Wert bei der Auslegungs-Regeldifferenz
    let kVs = flow_req / sqrtDp;

    // Untergrenze: Ventil-Δp darf kvsMaxDpRadiator nicht überschreiten
    const kVs_min = flow_req / Math.sqrt(kvsMaxDpRadiator / 1e5);
    // Obergrenze aus maximalem Volumenstrom (voll geöffnet)
    const kVs_maxFlow = kvsMaxFlowRadiator / sqrtDp;
    // Obergrenze aus minimaler Spreizung (voll geöffnet)
    const flow_minSpread = flowForMinSpread(kvsMinSpread, supplyTemp, roomAtDesign, d.nominalPower, d.exponent as number | undefined);
    const kVs_maxSpread = flow_minSpread / sqrtDp;

    const kVs_max = Math.min(kVs_maxFlow, kVs_maxSpread);
    kVs = Math.max(kVs_min, Math.min(kVs, kVs_max));

    // Bei Ventilen mit Differenzdruckregler ist der freigegebene Volumenstrom
    // maßgebend – die Auswahl berücksichtigt deshalb den verfügbaren Druck.
    const valvePreset = designValvePreset(insert, kVs, designDeviationK, dpAvail);
    return {
      nodeId: node.id,
      valveType: insert.id,
      valvePreset,
      designDeviationK,
      designRoomTemp: roomAtDesign,
      requiredKv: kVs,
      presetKv: valveKvsAt(insert, valvePreset, designDeviationK),
      designFlowM3h: flow_req,
      regulatedFlowM3h: valveRegulatedFlowM3h(insert, valvePreset, designDeviationK),
    };
  };

  const insertOf = (node: HydraNode): ValveInsert | undefined =>
    getValveInsert((node.data as RadiatorData).valveType) ?? getValveInsert(DEFAULT_VALVE_INSERT_ID);

  const applyPresets = (presets: Map<string, number>): HydraNode[] =>
    nodes.map(n => {
      const preset = presets.get(n.id);
      const insert = preset != null ? insertOf(n) : undefined;
      if (preset == null || !insert) return n;
      return { ...n, data: { ...n.data, valveType: insert.id, valvePreset: preset } } as HydraNode;
    });

  // Start: alle Ventile vollständig geöffnet (größte Voreinstellung)
  const presets = new Map<string, number>(
    radiatorNodes.map(n => [n.id, insertOf(n)?.presetCount ?? 1])
  );

  let results: ValveDesignResult[] = [];
  const MAX_ITERATIONS = 12;
  for (let iteration = 0; iteration < MAX_ITERATIONS; iteration++) {
    const hydraulics = solveHydraulics(applyPresets(presets), edges, radiatorTemps, { supplyTemp });
    if (hydraulics.error) return { results: [], error: hydraulics.error, converged: false };

    results = [];
    for (const node of radiatorNodes) {
      const insert = insertOf(node);
      if (!insert) continue;
      const dpAvail = hydraulics.radiatorFlows.find(r => r.nodeId === node.id)?.availablePressurePa ?? 0;
      const r = designOne(node, dpAvail, insert);
      if (r) results.push(r);
    }

    let changed = false;
    for (const r of results) {
      if (presets.get(r.nodeId) !== r.valvePreset) { presets.set(r.nodeId, r.valvePreset); changed = true; }
    }
    if (!changed) return { results, converged: true };
  }
  return { results, converged: false };
}
