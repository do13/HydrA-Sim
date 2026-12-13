/**
 * Zusammenfassung eines Simulationslaufs für den Druckbericht.
 *
 * Temperaturen, Leistungen und Ventilhübe werden über den **Auswertezeitraum**
 * gemittelt (Standard: zweite Hälfte der Simulation), damit das Aufheizen nach
 * dem Start die Werte nicht verfälscht. Energiemengen und Erzeugerstarts
 * gelten für den ganzen Lauf.
 */
import type { SimulationResult } from './simulation';
import type { HydraNode, PipeEdgeData, GlobalParams, RadiatorData, HeatGeneratorData } from '../types';
import { groupRooms, syncRoomFields } from './rooms';
import { designHeatLoadW } from './thermodynamics';

export interface Range { avg: number; min: number; max: number }

export interface SimRoomSummary {
  key: string;
  name: string;
  /** Anzahl Heizflächen im Raum. */
  emitters: number;
  targetTemp: number;
  /** Raumtemperatur am Ende der Simulation [°C]. */
  endTemp: number;
  /** Raumtemperatur im Auswertezeitraum [°C]. */
  temp: Range;
  /** Mittlere an den Raum abgegebene Leistung im Auswertezeitraum [W]. */
  avgHeatW: number;
  /** Wärmeverlust bei Solltemperatur und Außentemperatur der Simulation [W]. */
  heatLoadW: number;
  /** Mittlerer Ventilhub der Heizflächen (0..1) im Auswertezeitraum. */
  avgValvePos: number;
}

export interface SimMixerSummary {
  nodeId: string;
  label: string;
  targetTemp: number;
  supplyTemp: Range;
  avgHeatW: number;
  avgSecondaryFlowLh: number;
}

export interface SimGeneratorSummary {
  label: string;
  /** Erzeugte Wärme über den ganzen Lauf [Wh]. */
  generatedWh: number;
  powerW: Range;
  /** Vorlauf am Erzeugeraustritt [°C]. */
  supplyTemp: Range;
  /** Rücklauf am Erzeugereintritt [°C]. */
  returnTemp: Range;
  /** Einschaltvorgänge über den ganzen Lauf (ein beim Start zählt mit). */
  starts: number;
  /** Anteil der Zeit, in der der Erzeuger läuft (Auswertezeitraum). */
  onFraction: number;
}

export interface SimulationSummary {
  durationH: number;
  timeStepS: number;
  outsideTemp: number;
  /** Beginn des Auswertezeitraums [s]. */
  windowStartS: number;
  /** Gesamtvolumenstrom des Heizkreises im Auswertezeitraum [l/h]. */
  flowLh: Range;
  generator: SimGeneratorSummary | null;
  rooms: SimRoomSummary[];
  mixers: SimMixerSummary[];
}

/** Zeitgewichtete Mittelwerte und Spannweite einer Größe über die Schritte ab `from`. */
function rangeOf(result: SimulationResult, from: number, get: (i: number) => number | undefined): Range {
  let sum = 0, w = 0, min = Infinity, max = -Infinity;
  for (let i = 1; i < result.length; i++) {
    if (result[i].time <= from) continue;
    const v = get(i);
    if (v == null || !Number.isFinite(v)) continue;
    const dt = result[i].time - result[i - 1].time;
    sum += v * dt; w += dt;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return w > 0 ? { avg: sum / w, min, max } : { avg: NaN, min: NaN, max: NaN };
}

export function summarizeSimulation(
  result: SimulationResult,
  nodes: HydraNode[],
  globalParams: GlobalParams,
  windowFraction = 0.5,
): SimulationSummary {
  const last = result[result.length - 1];
  const durationS = last?.time ?? 0;
  const windowStartS = durationS * (1 - windowFraction);
  const range = (get: (i: number) => number | undefined) => rangeOf(result, windowStartS, get);

  // ── Räume ──────────────────────────────────────────────────────────────────
  const radIdx = new Map(result[0]?.radiators.map((r, k) => [r.nodeId, k]) ?? []);
  const radAt = (i: number, id: string) => {
    const k = radIdx.get(id);
    const r = k != null ? result[i].radiators[k] : undefined;
    return r?.nodeId === id ? r : result[i].radiators.find(x => x.nodeId === id);
  };
  const rooms: SimRoomSummary[] = groupRooms(syncRoomFields(nodes)).rooms
    .filter(room => radIdx.has(room.leadId))
    .map(room => {
      const d: RadiatorData = room.lead;
      const ids = room.memberIds.filter(id => radIdx.has(id));
      return {
        key: room.key,
        name: room.memberIds.length > 1 || !room.named ? room.name : `${room.name} – ${d.label}`,
        emitters: ids.length,
        targetTemp: d.targetTemp,
        endTemp: radAt(result.length - 1, room.leadId)?.roomTemp ?? NaN,
        temp: range(i => radAt(i, room.leadId)?.roomTemp),
        avgHeatW: range(i => ids.reduce((s, id) => {
          const r = radAt(i, id);
          return s + (r ? (r.roomHeatW ?? r.heatW) : 0);
        }, 0)).avg,
        heatLoadW: designHeatLoadW(d.roomHeatLoss, d.targetTemp, globalParams.outsideTemp),
        avgValvePos: range(i => ids.reduce((s, id) => s + (radAt(i, id)?.valvePos ?? 0), 0) / Math.max(1, ids.length)).avg,
      };
    });

  // ── Mischerkreise ─────────────────────────────────────────────────────────
  const mixers: SimMixerSummary[] = (result[0]?.mixers ?? []).map(m0 => {
    const at = (i: number) => result[i].mixers?.find(m => m.nodeId === m0.nodeId);
    return {
      nodeId: m0.nodeId,
      label: m0.label,
      targetTemp: m0.targetTemp,
      // Ohne Durchfluss hat der Mischerkreis keinen aussagekräftigen Vorlauf
      supplyTemp: range(i => { const m = at(i); return m && m.secondaryFlowM3h > 1e-6 ? m.supplyTemp : undefined; }),
      avgHeatW: range(i => at(i)?.heatW).avg,
      avgSecondaryFlowLh: range(i => { const m = at(i); return m ? m.secondaryFlowM3h * 1000 : undefined; }).avg,
    };
  });

  // ── Wärmeerzeuger ─────────────────────────────────────────────────────────
  const genNode = nodes.find(n => n.type === 'heat-generator');
  let generator: SimGeneratorSummary | null = null;
  if (genNode && result.some(p => p.buffer)) {
    let generatedWh = 0, starts = result[0].buffer?.generatorOn ? 1 : 0;
    for (let i = 1; i < result.length; i++) {
      const b = result[i].buffer;
      if (!b) continue;
      generatedWh += b.generatorPowerW * (result[i].time - result[i - 1].time) / 3600;
      if (b.generatorOn && !result[i - 1].buffer?.generatorOn) starts++;
    }
    generator = {
      label: (genNode.data as HeatGeneratorData).label,
      generatedWh,
      powerW: range(i => result[i].buffer?.generatorPowerW),
      supplyTemp: range(i => result[i].buffer?.generatorSupplyTemp ?? result[i].supplyTemp),
      returnTemp: range(i => result[i].buffer?.generatorReturnTemp ?? result[i].returnTemp),
      starts,
      onFraction: range(i => (result[i].buffer?.generatorOn ? 1 : 0)).avg,
    };
  }

  return {
    durationH: durationS / 3600,
    timeStepS: globalParams.timeStep,
    outsideTemp: globalParams.outsideTemp,
    windowStartS,
    flowLh: range(i => result[i].totalFlowM3h * 1000),
    generator,
    rooms,
    mixers,
  };
}

/**
 * Kennung der Eingaben einer Simulation: ändert sich, sobald sich Netz oder
 * Parameter ändern – nicht aber durch Verschieben/Auswählen von Elementen oder
 * durch die Kopfdaten des Druckberichts.
 */
export function simulationInputKey(nodes: HydraNode[], edges: PipeEdgeData[], globalParams: GlobalParams): string {
  // undefined-Felder lässt JSON.stringify weg
  const params = { ...globalParams, reportMeta: undefined, kvsSnapshots: undefined };
  return JSON.stringify({
    n: nodes.map(n => [n.id, n.type, n.data]),
    e: edges.map(e => [e.id, e.source, e.sourceHandle, e.target, e.targetHandle, e.data]),
    p: params,
  });
}

// ── Zeitreihen und Achsen für die Diagramme im Druckbericht ─────────────────

export interface SimulationSeries {
  /** Zeit [h] je Schritt. */
  hours: number[];
  /** true: Werte am Wärmeerzeuger; false: am Eintritt des Heizkreises (feste Quelle). */
  atGenerator: boolean;
  supply: number[];
  return: number[];
  /** Erzeugerleistung [kW]; null ohne Wärmeerzeuger. */
  powerKW: number[] | null;
  /** Mischer-Vorlauf [°C]; null, solange der Mischerkreis nicht durchströmt wird. */
  mixers: { nodeId: string; label: string; supply: (number | null)[] }[];
}

export function simulationSeries(result: SimulationResult): SimulationSeries {
  const atGenerator = result.some(p => p.buffer);
  return {
    hours: result.map(p => p.time / 3600),
    atGenerator,
    supply: result.map(p => p.buffer?.generatorSupplyTemp ?? p.supplyTemp),
    return: result.map(p => p.buffer?.generatorReturnTemp ?? p.returnTemp),
    powerKW: atGenerator ? result.map(p => (p.buffer?.generatorPowerW ?? 0) / 1000) : null,
    mixers: (result[0]?.mixers ?? []).map(m0 => ({
      nodeId: m0.nodeId,
      label: m0.label,
      supply: result.map(p => {
        const m = p.mixers?.find(x => x.nodeId === m0.nodeId);
        return m && m.secondaryFlowM3h > 1e-6 ? m.supplyTemp : null;
      }),
    })),
  };
}

/**
 * Runde Achsteilung: Schrittweite 1, 2, 2,5 oder 5 × 10ⁿ, höchstens `maxTicks`
 * Teilstriche; der Bereich wird auf ganze Schritte erweitert.
 */
export function niceTicks(min: number, max: number, maxTicks = 6): { lo: number; hi: number; step: number; ticks: number[] } {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { lo: 0, hi: 1, step: 1, ticks: [0, 1] };
  if (max - min < 1e-9) { min -= 0.5; max += 0.5; }
  const raw = (max - min) / Math.max(1, maxTicks - 1);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(f => f * mag).find(s => s >= raw - 1e-12)!;
  const lo = Math.floor(min / step + 1e-9) * step;
  const hi = Math.ceil(max / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let v = lo; v <= hi + step * 1e-6; v += step) ticks.push(Math.round(v / step) * step);
  return { lo, hi, step, ticks };
}
