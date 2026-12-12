/**
 * Daten für den druckbaren Nachweis des hydraulischen Abgleichs.
 *
 * Grundlage ist derselbe statische Abgleich wie im Bildschirmbericht
 * („⚖ Abgleich"): Raumtemperaturen = Starttemperaturen, Vorlauftemperatur wie
 * `resolveSupplyTemp`. Gegliedert nach den Inhalten des VdZ-Formulars
 * „Bestätigung des hydraulischen Abgleichs" (Anlage, Pumpe, Räume mit
 * Heizlast, Heizfläche, Ventil und Voreinstellung, Volumenstrom).
 */
import type {
  HydraNode, PipeEdgeData, GlobalParams, RadiatorData, PumpData, HeatGeneratorData, MixerData, PipeData,
} from '../types';
import { solveHydraulics, radiatorEquilibriumTemp, type HydraulicResult } from './hydraulics';
import { resolveSupplyTemp } from './valveDesign';
import { designHeatLoadW } from './thermodynamics';
import { isFloorHeating, floorPartOf } from './floorHeating';
import { getValveInsert } from '../utils/valveInserts';
import { getFitting, fittingKv, fittingMaxSetting, formatFittingSetting } from '../utils/fittings';
import { getRadiatorMaker } from '../utils/radiatorCatalog';

export interface ReportRoomRow {
  nodeId: string;
  label: string;
  /** Mischerkreis, hinter dem die Heizfläche liegt. */
  circuit?: string;
  targetTemp: number;
  /** Heizlast [W] = Wärmeverlust · (T_Soll − T_außen). */
  heatLoadW: number;
  /** Heizfläche (Bauart, Maße). */
  emitter: string;
  /** Normleistung 75/65/20 °C [W] (Heizkörper). */
  nominalW?: number;
  /** Leistung im Abgleichzustand [W]. */
  heatW: number;
  supplyTemp: number;
  returnTemp?: number;
  flowLh: number;
  valve: string;
  lockshield?: string;
  /** Verfügbarer Differenzdruck am Heizkörperabgang [mbar]. */
  availableMbar: number;
  /** Raumtemperatur im Gleichgewicht [°C]. */
  equilibriumTemp?: number;
  warnings: string[];
}

export interface ReportBalancingValve {
  edgeId: string;
  from: string;
  to: string;
  valve: string;
  setting: string;
  kv: number;
  flowLh: number;
  dpMbar: number;
}

export interface ReportMixer {
  label: string;
  targetTemp: number;
  supplyTemp: number;
  returnTemp: number;
  primaryFlowLh: number;
  secondaryFlowLh: number;
  pumpMbar: number;
  heatW: number;
}

export interface BalanceReport {
  error?: string;
  outsideTemp: number;
  supplyTemp: number;
  returnTemp?: number;
  designDeviationK: number;
  generator?: { label: string; maxPowerW: number; targetTemp: number };
  pump?: { label: string; mode: string; setpoint: string; pressureMbar: number; flowLh: number };
  totalFlowLh: number;
  totalHeatLoadW: number;
  totalHeatW: number;
  totalNominalW: number;
  totalFloorAreaM2: number;
  rooms: ReportRoomRow[];
  balancingValves: ReportBalancingValve[];
  mixers: ReportMixer[];
  /** Hydraulik-Ergebnis (für das Schema). */
  hydraulics?: HydraulicResult;
}

const mbar = (pa: number) => pa / 100;
const fmt = (v: number, digits = 1) => v.toFixed(digits).replace('.', ',');

const PUMP_MODE: Record<string, string> = {
  'constant-pressure': 'Δp konstant',
  'proportional-pressure': 'Δp variabel',
  'constant-flow': 'Volumenstrom konstant',
  'efficiency-curve': 'Kennlinie',
};
const GEN_PUMP_MODE: Record<string, string> = {
  proportional: 'Volumenstrom leistungsabhängig',
  constant: 'Volumenstrom konstant',
  'constant-pressure': 'Δp konstant',
  'proportional-pressure': 'Δp variabel',
  'follow-secondary': 'folgt Sekundärkreis',
};

function emitterText(d: RadiatorData): string {
  if (isFloorHeating(d)) {
    return `Fußbodenheizung ${fmt(d.floorArea ?? 0)} m², VA ${d.pipeSpacingCm ?? 15} cm${d.floorSystem === 'milled' ? ', gefräst' : ''}`;
  }
  let t = 'Heizkörper';
  if (d.catalog) {
    const m = getRadiatorMaker(d.catalog.maker);
    t = `${m ? m.name.replace(/ \(.*\)$/, '') + ' ' : ''}Typ ${d.catalog.type}, ${d.catalog.heightMm} × ${d.catalog.lengthMm} mm`;
  }
  const f = floorPartOf(d);
  if (f && !isFloorHeating(d)) t += ` + Rücklauf-FBH ${fmt(f.floorArea ?? 0)} m²`;
  return t;
}

function valveText(d: RadiatorData): string {
  const ins = getValveInsert(d.valveType);
  if (!ins) return d.valveType ? `${d.valveType} / ${d.valvePreset ?? '–'}` : `kVs ${d.kVs}`;
  return ins.presetCount > 1 ? `${ins.name} / ${d.valvePreset ?? ins.presetCount}` : `${ins.name} (ohne Voreinst.)`;
}

function lockshieldText(d: RadiatorData): string | undefined {
  const f = getFitting(d.lockshield?.type);
  return f ? `${f.name} / ${formatFittingSetting(d.lockshield?.setting ?? fittingMaxSetting(f))}` : undefined;
}

/** Statischer Abgleich wie „⚖ Abgleich" in der Oberfläche. */
export function solveStaticBalance(nodes: HydraNode[], edges: PipeEdgeData[], globalParams: GlobalParams): HydraulicResult {
  const radiatorTemps = new Map(
    nodes.filter(n => n.type === 'radiator').map(n => [n.id, (n.data as RadiatorData).roomStartTemp]),
  );
  const genNode = nodes.find(n => n.type === 'heat-generator');
  const supplyTemp = resolveSupplyTemp(nodes, globalParams);
  const genPumpMode = (genNode?.data as HeatGeneratorData | undefined)?.pumpMode;
  const isGenPressureMode = genPumpMode === 'constant-pressure' || genPumpMode === 'proportional-pressure';
  const generatorFlow = genNode && !isGenPressureMode
    ? ((genNode.data as HeatGeneratorData).pumpConstantFlow ?? 0.5)
    : undefined;
  return {
    ...solveHydraulics(nodes, edges, radiatorTemps, { supplyTemp, generatorFlow }),
    outsideTemp: globalParams.outsideTemp,
    supplyTempUsed: supplyTemp,
  };
}

export function buildBalanceReport(nodes: HydraNode[], edges: PipeEdgeData[], globalParams: GlobalParams): BalanceReport {
  const h = solveStaticBalance(nodes, edges, globalParams);
  const supplyTemp = h.supplyTempUsed ?? resolveSupplyTemp(nodes, globalParams);
  const designDeviationK = globalParams.kvsDesignDeviationK ?? 2;
  const empty: BalanceReport = {
    outsideTemp: globalParams.outsideTemp, supplyTemp, designDeviationK,
    totalFlowLh: 0, totalHeatLoadW: 0, totalHeatW: 0, totalNominalW: 0, totalFloorAreaM2: 0,
    rooms: [], balancingValves: [], mixers: [],
  };
  if (h.error) return { ...empty, error: h.error };

  const byId = new Map(nodes.map(n => [n.id, n]));
  const labelOf = (id: string) => String((byId.get(id)?.data as { label?: string } | undefined)?.label ?? id);

  const rooms: ReportRoomRow[] = [];
  for (const r of h.radiatorFlows) {
    const node = byId.get(r.nodeId);
    if (node?.type !== 'radiator') continue;
    const d = node.data as RadiatorData;
    const heatLoadW = designHeatLoadW(d.roomHeatLoss, d.targetTemp, globalParams.outsideTemp);
    const supplyHere = r.supplyTemp ?? supplyTemp;
    const eq = d.disabled ? null : radiatorEquilibriumTemp(d, supplyHere, r.availablePressurePa, globalParams.outsideTemp, d.roomHeatLoss);
    const heatW = r.heatW ?? 0;
    const warnings: string[] = [];
    if (eq != null && eq < d.targetTemp - 0.5) warnings.push(`Soll ${fmt(d.targetTemp)} °C wird nicht erreicht (${fmt(eq)} °C)`);
    if (eq != null && eq > d.targetTemp + 1.5) warnings.push(`überversorgt (${fmt(eq)} °C)`);
    if (r.availablePressurePa > globalParams.kvsMaxDpRadiator * 2) warnings.push(`hoher Differenzdruck (${fmt(mbar(r.availablePressurePa), 0)} mbar) – Geräuschgefahr`);
    if (r.surfaceTemp != null && r.surfaceTemp > 29) warnings.push(`Oberfläche ${fmt(r.surfaceTemp)} °C > 29 °C`);
    rooms.push({
      nodeId: r.nodeId,
      label: d.label,
      circuit: r.circuitId ? labelOf(r.circuitId) : undefined,
      targetTemp: d.targetTemp,
      heatLoadW,
      emitter: emitterText(d),
      nominalW: isFloorHeating(d) ? undefined : d.nominalPower,
      heatW,
      supplyTemp: supplyHere,
      returnTemp: r.returnTemp,
      flowLh: r.flowM3h * 1000,
      valve: valveText(d),
      lockshield: lockshieldText(d),
      availableMbar: mbar(r.availablePressurePa),
      equilibriumTemp: eq ?? undefined,
      warnings,
    });
  }

  const balancingValves: ReportBalancingValve[] = edges.flatMap(e => {
    const pd = e.data as PipeData | undefined;
    const f = getFitting(pd?.balancingValve?.type);
    if (!pd || !f) return [];
    const setting = pd.balancingValve?.setting ?? fittingMaxSetting(f);
    const kv = fittingKv(f, setting);
    const flow = h.edgeFlows.get(e.id) ?? 0;
    return [{
      edgeId: e.id, from: labelOf(e.source), to: labelOf(e.target), valve: f.name,
      setting: formatFittingSetting(setting), kv, flowLh: flow * 1000, dpMbar: mbar(1e5 * (flow / kv) ** 2),
    }];
  });

  const mixers: ReportMixer[] = (h.mixers ?? []).map(m => ({
    label: String((byId.get(m.nodeId)?.data as MixerData | undefined)?.label ?? m.nodeId),
    targetTemp: m.targetTemp, supplyTemp: m.supplyTemp, returnTemp: m.returnTemp,
    primaryFlowLh: m.primaryFlowM3h * 1000, secondaryFlowLh: m.secondaryFlowM3h * 1000,
    pumpMbar: mbar(m.pumpPressurePa), heatW: m.heatW,
  }));

  // Erzeuger und Pumpe
  const genNode = nodes.find(n => n.type === 'heat-generator');
  const gd = genNode?.data as HeatGeneratorData | undefined;
  const generator = gd ? { label: gd.label, maxPowerW: gd.maxPower, targetTemp: gd.targetTemp } : undefined;
  const pumpNode = nodes.find(n => n.type === 'pump');
  let pump: BalanceReport['pump'];
  const flowLh = (h.primaryFlowM3h ?? h.totalFlowM3h) * 1000;
  if (pumpNode) {
    const p = pumpNode.data as PumpData;
    const setpoint = p.mode === 'constant-pressure' ? `${fmt(mbar(p.constantPressure), 0)} mbar (${fmt(p.constantPressure / 9810, 2)} m)`
      : p.mode === 'proportional-pressure' ? `H_max ${fmt(p.maxHead, 2)} m bei ${fmt(p.constantFlow, 2)} m³/h`
      : p.mode === 'constant-flow' ? `${fmt(p.constantFlow * 1000, 0)} l/h`
      : 'Herstellerkennlinie';
    pump = { label: p.label, mode: PUMP_MODE[p.mode] ?? p.mode, setpoint, pressureMbar: mbar(h.pumpPressurePa), flowLh: h.totalFlowM3h * 1000 };
  } else if (gd) {
    const setpoint = gd.pumpMode === 'constant-pressure' ? `${fmt(mbar(gd.pumpConstantPressure ?? (gd.pumpMaxHead ?? 6) * 10000), 0)} mbar`
      : gd.pumpMode === 'constant' ? `${fmt(gd.pumpConstantFlow * 1000, 0)} l/h`
      : gd.pumpMode === 'proportional-pressure' ? `H_max ${fmt(gd.pumpMaxHead ?? 6, 2)} m`
      : `${fmt(gd.pumpMinFlow * 1000, 0)} … ${fmt(gd.pumpMaxFlow * 1000, 0)} l/h`;
    pump = {
      label: `${gd.label} (integrierte Pumpe)`, mode: GEN_PUMP_MODE[gd.pumpMode] ?? gd.pumpMode, setpoint,
      pressureMbar: mbar(h.primaryPumpPressurePa ?? h.pumpPressurePa), flowLh,
    };
  }
  const driver = nodes.find(n => n.type === 'pump' || n.type === 'heat-generator');

  return {
    outsideTemp: globalParams.outsideTemp,
    supplyTemp,
    returnTemp: driver ? h.nodeReturnTemps.get(driver.id) : undefined,
    designDeviationK,
    generator,
    pump,
    totalFlowLh: h.totalFlowM3h * 1000,
    totalHeatLoadW: rooms.reduce((s, r) => s + r.heatLoadW, 0),
    totalHeatW: rooms.reduce((s, r) => s + r.heatW, 0),
    totalNominalW: rooms.reduce((s, r) => s + (r.nominalW ?? 0), 0),
    totalFloorAreaM2: h.radiatorFlows.reduce((s, r) => {
      const d = byId.get(r.nodeId)?.data as RadiatorData | undefined;
      const f = byId.get(r.nodeId)?.type === 'radiator' && d ? floorPartOf(d) : undefined;
      return s + (f?.floorArea ?? 0);
    }, 0),
    rooms,
    balancingValves,
    mixers,
    hydraulics: h,
  };
}
