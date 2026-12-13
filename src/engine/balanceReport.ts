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
import { solveHydraulics, type HydraulicResult } from './hydraulics';
import { resolveSupplyTemp, emitterHeatRequirements, designStateRoomTemps } from './valveDesign';
import { groupRooms, syncRoomFields, roomEquilibriumTemp } from './rooms';
import { designHeatLoadW } from './thermodynamics';
import { isFloorHeating, floorPartOf } from './floorHeating';
import { formatValveSetting, getValveInsert } from '../utils/valveInserts';
import { getFitting, fittingKv, fittingMaxSetting, formatFittingSetting } from '../utils/fittings';
import { getRadiatorMaker } from '../utils/radiatorCatalog';

/** Eine Heizfläche. */
export interface ReportRoomRow {
  nodeId: string;
  label: string;
  /** Schlüssel des Raums (siehe `ReportRoom.key`). */
  roomKey: string;
  /** Anteil an der Raumheizlast, für den ausgelegt wird [W]. */
  heatShareW: number;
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

/** Ein Raum mit seinen Heizflächen. */
export interface ReportRoom {
  key: string;
  name: string;
  /** über einen Raumnamen gebildet (sonst: Einzelraum einer Heizfläche) */
  named: boolean;
  targetTemp: number;
  heatLoadW: number;
  heatW: number;
  /** Raumtemperatur im Gleichgewicht aller Heizflächen [°C]. */
  equilibriumTemp?: number;
  warnings: string[];
  emitters: ReportRoomRow[];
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
  /** Räume (mit ihren Heizflächen) in Zeichenreihenfolge. */
  rooms: ReportRoom[];
  /** Alle Heizflächen. */
  emitters: ReportRoomRow[];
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
  } else if (d.designation?.trim()) {
    t = d.designation.trim();
  }
  const f = floorPartOf(d);
  if (f && !isFloorHeating(d)) t += ` + Rücklauf-FBH ${fmt(f.floorArea ?? 0)} m²`;
  return t;
}

function valveText(d: RadiatorData): string {
  const ins = getValveInsert(d.valveType);
  if (!ins) return d.valveType ? `${d.valveType} / ${d.valvePreset ?? '–'}` : `kVs ${d.kVs}`;
  return ins.presetCount > 1 ? `${ins.name} / ${formatValveSetting(ins, d.valvePreset, d.valveFlowSettingLpm)}` : `${ins.name} (ohne Voreinst.)`;
}

function lockshieldText(d: RadiatorData): string | undefined {
  const f = getFitting(d.lockshield?.type);
  return f ? `${f.name} / ${formatFittingSetting(d.lockshield?.setting ?? fittingMaxSetting(f))}` : undefined;
}

/** Statischer Abgleich wie „⚖ Abgleich" in der Oberfläche. */
export function solveStaticBalance(nodes: HydraNode[], edges: PipeEdgeData[], globalParams: GlobalParams): HydraulicResult {
  const radiatorTemps = designStateRoomTemps(nodes, globalParams);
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

export function buildBalanceReport(inputNodes: HydraNode[], edges: PipeEdgeData[], globalParams: GlobalParams): BalanceReport {
  const nodes = syncRoomFields(inputNodes);
  const roomIndex = groupRooms(nodes);
  const h = solveStaticBalance(nodes, edges, globalParams);
  const supplyTemp = h.supplyTempUsed ?? resolveSupplyTemp(nodes, globalParams);
  const designDeviationK = globalParams.kvsDesignDeviationK ?? 2;
  const empty: BalanceReport = {
    outsideTemp: globalParams.outsideTemp, supplyTemp, designDeviationK,
    totalFlowLh: 0, totalHeatLoadW: 0, totalHeatW: 0, totalNominalW: 0, totalFloorAreaM2: 0,
    rooms: [], emitters: [], balancingValves: [], mixers: [],
  };
  if (h.error) return { ...empty, error: h.error };

  const byId = new Map(nodes.map(n => [n.id, n]));
  const labelOf = (id: string) => String((byId.get(id)?.data as { label?: string } | undefined)?.label ?? id);

  const flowOf = new Map(h.radiatorFlows.map(r => [r.nodeId, r]));
  const supplyOf = (id: string) => flowOf.get(id)?.supplyTemp ?? supplyTemp;
  const heatReq = emitterHeatRequirements(nodes, globalParams, supplyOf, roomIndex);

  const emitters: ReportRoomRow[] = [];
  const rooms: ReportRoom[] = [];
  for (const room of roomIndex.rooms) {
    const lead = room.lead;
    const heatLoadW = designHeatLoadW(lead.roomHeatLoss, lead.targetTemp, globalParams.outsideTemp);
    const members: ReportRoomRow[] = [];
    const eqMembers: { data: RadiatorData; supplyTemp: number; availablePressurePa: number }[] = [];
    const warnings: string[] = [];
    for (const id of room.memberIds) {
      const r = flowOf.get(id);
      if (!r) continue;
      const d = byId.get(id)!.data as RadiatorData;
      const supplyHere = supplyOf(id);
      eqMembers.push({ data: d, supplyTemp: supplyHere, availablePressurePa: r.availablePressurePa });
      const multi = room.memberIds.length > 1;
      const who = multi ? `${d.label}: ` : '';
      if (r.availablePressurePa > globalParams.kvsMaxDpRadiator * 2) warnings.push(`${who}hoher Differenzdruck (${fmt(mbar(r.availablePressurePa), 0)} mbar) – Geräuschgefahr`);
      if (r.surfaceTemp != null && r.surfaceTemp > 29) warnings.push(`${who}Oberfläche ${fmt(r.surfaceTemp)} °C > 29 °C`);
      members.push({
        nodeId: id,
        label: d.label,
        roomKey: room.key,
        heatShareW: heatReq.get(id) ?? 0,
        circuit: r.circuitId ? labelOf(r.circuitId) : undefined,
        targetTemp: lead.targetTemp,
        heatLoadW,
        emitter: emitterText(d),
        nominalW: isFloorHeating(d) ? undefined : d.nominalPower,
        heatW: r.heatW ?? 0,
        supplyTemp: supplyHere,
        returnTemp: r.returnTemp,
        flowLh: r.flowM3h * 1000,
        valve: valveText(d),
        lockshield: lockshieldText(d),
        availableMbar: mbar(r.availablePressurePa),
        warnings: [],
      });
    }
    if (members.length === 0) continue;
    // Anteile der Heizflächen (wie in der Auslegung) auf die Raumheizlast bezogen
    const reqSum = members.reduce((s, m) => s + m.heatShareW, 0);
    for (const m of members) m.heatShareW = reqSum > 0 ? heatLoadW * m.heatShareW / reqSum : heatLoadW / members.length;
    const active = eqMembers.filter(m => !m.data.disabled);
    const eq = active.length > 0 && lead.roomHeatLoss > 0
      ? roomEquilibriumTemp(active, globalParams.outsideTemp, lead.roomHeatLoss)
      : undefined;
    if (eq != null && eq < lead.targetTemp - 0.5) warnings.unshift(`Soll ${fmt(lead.targetTemp)} °C wird nicht erreicht (${fmt(eq)} °C)`);
    if (eq != null && eq > lead.targetTemp + 1.5) warnings.unshift(`überversorgt (${fmt(eq)} °C)`);
    for (const m of members) { m.equilibriumTemp = eq; m.warnings = warnings; }
    emitters.push(...members);
    rooms.push({
      key: room.key, name: room.name, named: room.named, targetTemp: lead.targetTemp, heatLoadW,
      heatW: members.reduce((s, m) => s + m.heatW, 0), equilibriumTemp: eq, warnings, emitters: members,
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
    totalNominalW: emitters.reduce((s, r) => s + (r.nominalW ?? 0), 0),
    totalFloorAreaM2: h.radiatorFlows.reduce((s, r) => {
      const d = byId.get(r.nodeId)?.data as RadiatorData | undefined;
      const f = byId.get(r.nodeId)?.type === 'radiator' && d ? floorPartOf(d) : undefined;
      return s + (f?.floorArea ?? 0);
    }, 0),
    rooms,
    emitters,
    balancingValves,
    mixers,
    hydraulics: h,
  };
}
