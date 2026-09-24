import type { HydraNode, PipeEdgeData, PipeData, PipeRail, RadiatorData, PumpData, BufferData, FlowBypassData, HeatGeneratorData } from '../types';
import { computeRadiatorHeat, computeEquilibriumRoomTemp } from './thermodynamics';
import { discoverTopology, type TopologyInfo } from './topology';
import { computePrimaryFlow } from './bufferStorage';
import {
  getValveInsert, LEGACY_PROPORTIONAL_BAND_K,
  valveKvsAt, valveRegulatedFlowM3h, valveRelativeOpening,
} from '../utils/valveInserts';

// ── Physical constants ────────────────────────────────────────────────────────

const WATER_DENSITY = 975; // kg/m³ at ~65 °C
const LAMBDA = 0.03; // fixed Darcy friction factor (turbulent, smooth pipes)
const RHO_CP = 975 * 4180; // J/(m³·K)

// ── Pump characteristic curve ────────────────────────────────────────────────

/**
 * Physical pump maximum delivery head at a given flow (quadratic curve + power limit).
 * Independent of operating mode – usable as envelope for any mode.
 */
export function pumpPhysicalMaxHead(maxHead_m: number, maxPower_W: number, flowM3h: number): number {
  const p_max_Pa = maxHead_m * 10000;
  const Q_m3s = flowM3h / 3600;
  const Q_rated_m3s = maxPower_W / p_max_Pa;
  const quadraticHead = p_max_Pa * Math.max(0, 1 - Math.pow(Q_m3s / Q_rated_m3s, 2));
  const powerLimitHead = flowM3h > 0.0001 ? (maxPower_W / Q_m3s) : p_max_Pa;
  return Math.min(quadraticHead, powerLimitHead);
}

function pumpCurveDeliveryHead(pumpData: PumpData, flowM3h: number): number {
  if (pumpData.mode !== 'efficiency-curve') return 0;
  return pumpPhysicalMaxHead(pumpData.maxHead, pumpData.maxPower, flowM3h);
}

// ── Pump operating point solvers ─────────────────────────────────────────────

/** Efficiency-curve mode: iterative fixpoint to find curve ∩ system intersection. */
function solvePumpOperatingPoint(pumpData: PumpData, R_system: number): { Q_m3s: number; pumpPressure: number } {
  const p_max_Pa = pumpData.maxHead * 10000;
  const Q_rated_m3s = pumpData.maxPower / p_max_Pa;
  let Q = Q_rated_m3s;
  for (let iter = 0; iter < 50; iter++) {
    const p_available = pumpCurveDeliveryHead(pumpData, Q * 3600);
    const Q_new = Math.sqrt(Math.max(0, p_available / R_system));
    if (Math.abs(Q_new - Q) < Math.max(1e-10, 1e-6 * Q)) return { Q_m3s: Q_new, pumpPressure: p_available };
    Q = Q_new;
  }
  return { Q_m3s: Q, pumpPressure: pumpCurveDeliveryHead(pumpData, Q * 3600) };
}

/**
 * Proportionaldruck: Δp = p_max × (0.5 + 0.5 × min(Q/Q_design, 1))
 * Optionally limited by the physical pump curve (when maxHead/maxPower are set).
 * Iterative solution since Δp depends on Q which depends on Δp.
 */
export function solvePropPressureOperatingPoint(
  maxHead_Pa: number,
  Q_design_m3s: number,
  R_system: number,
  envelopeMaxHead_m = 0,
  envelopeMaxPower_W = 0
): { Q_m3s: number; pumpPressure: number } {
  const useEnvelope = envelopeMaxHead_m > 0 && envelopeMaxPower_W > 0;
  let Q = Math.min(Q_design_m3s * 0.5, Math.sqrt(maxHead_Pa / Math.max(1, R_system)));
  for (let iter = 0; iter < 60; iter++) {
    const qRatio = Math.min(1, Q / Math.max(1e-9, Q_design_m3s));
    const Dp_set = maxHead_Pa * (0.5 + 0.5 * qRatio);
    const Dp_env = useEnvelope ? pumpPhysicalMaxHead(envelopeMaxHead_m, envelopeMaxPower_W, Q * 3600) : Infinity;
    const Dp = Math.min(Dp_set, Dp_env);
    const Q_new = Math.sqrt(Math.max(0, Dp / R_system));
    if (Math.abs(Q_new - Q) < 1e-9) { Q = Q_new; break; }
    Q = 0.5 * Q + 0.5 * Q_new;
  }
  const qRatio = Math.min(1, Q / Math.max(1e-9, Q_design_m3s));
  const Dp_set = maxHead_Pa * (0.5 + 0.5 * qRatio);
  const Dp_env = useEnvelope ? pumpPhysicalMaxHead(envelopeMaxHead_m, envelopeMaxPower_W, Q * 3600) : Infinity;
  return { Q_m3s: Q, pumpPressure: Math.min(Dp_set, Dp_env) };
}

// ── Resistance / capacity formulas ────────────────────────────────────────────


/**
 * Pipe resistance.
 * @param rail fluid role – `both` (default) means the single drawn line stands for
 *   supply **and** return, so the length is counted twice. For explicitly wired
 *   supply (`vl`) or return (`rl`) pipes only the drawn length is counted, because
 *   the counterpart is a separate, explicitly drawn pipe.
 */
function pipeR(data: PipeData, rail: PipeRail = 'both'): number {
  const L = data.length * (rail === 'both' ? 2 : 1);
  const d = data.innerDiameter / 1000;
  const A = Math.PI * (d / 2) ** 2;
  const zeta = data.zetaValue ?? 0; // local resistance coefficient
  // Δp = (λ·L/D + ζ) · (ρ/2) · v² → R = (λ·L/D + ζ) · ρ / (2A²)
  return (LAMBDA * (L / d) + zeta) * WATER_DENSITY / (2 * A * A);
}

/**
 * Thermal mass of the water in a pipe [Wh/K].
 * @param rail siehe {@link pipeR}
 */
function pipeCapWh(data: PipeData, rail: PipeRail = 'both'): number {
  const d = data.innerDiameter / 1000;
  const A = Math.PI * (d / 2) ** 2;
  return RHO_CP * A * (data.length * (rail === 'both' ? 2 : 1)) / 3600;
}

/** Widerstand [Pa/(m³/s)²] eines Ventils mit dem wirksamen kV-Wert `kVm3h` [m³/h]. */
function valveKvR(kVm3h: number): number {
  const kVm3s = Math.max(kVm3h, 1e-9) / 3600;
  return 1e5 / (kVm3s * kVm3s);
}

function valveR(kVs: number, position: number): number {
  return valveKvR(kVs * Math.min(1, Math.max(0, position)));
}

/**
 * Regelabweichung des Thermostatventils: positiv, wenn der Raum zu kalt ist
 * (Ventil öffnet), negativ, wenn er zu warm ist (Ventil geschlossen).
 */
export function valveDeviation(data: RadiatorData, roomTemp: number): number {
  return data.targetTemp - roomTemp;
}

/**
 * Wirksamer kV-Wert [m³/h] des Heizkörperventils.
 *
 * Mit Ventileinsatz (`valveType`): kV-Wert aus der Einsatzkennlinie
 * (Voreinstellung × Regelabweichung) – der bisherige Proportionalbereich
 * entfällt damit vollständig.
 *
 * Ohne Ventileinsatz (Altdaten): konstanter kV-Wert × linearer Hub aus dem
 * Proportionalbereich (früheres Verhalten, damit gespeicherte Netze und
 * Beispiele unverändert bleiben).
 */
export function radiatorValveKv(data: RadiatorData, roomTemp: number): number {
  const insert = getValveInsert(data.valveType);
  const deviation = valveDeviation(data, roomTemp);
  if (insert) return valveKvsAt(insert, data.valvePreset ?? insert.presetCount, deviation);
  return Math.max(0, data.kVs) * thermostatPos(data, roomTemp);
}

/**
 * Relative Ventilöffnung 0..1 (Anzeige).
 *
 * Mit Ventileinsatz: auf den voll-offen-kV-Wert der eingestellten Voreinstellung
 * bezogen (ΔT ≥ 4 K ⇒ 1). Ohne Ventileinsatz: linearer Hub aus dem
 * Proportionalbereich (früheres Verhalten).
 */
export function radiatorValveOpening(data: RadiatorData, roomTemp: number): number {
  const insert = getValveInsert(data.valveType);
  const deviation = valveDeviation(data, roomTemp);
  if (insert) return valveRelativeOpening(insert, data.valvePreset ?? insert.presetCount, deviation);
  return thermostatPos(data, roomTemp);
}

/**
 * Volumenstrom-Begrenzung [m³/h] durch einen Differenzdruckregler (dynamisches
 * Ventil), `undefined` wenn das Ventil keinen hat.
 *
 * Der Regler hält einen festen Differenzdruck über dem **Ventileinsatz**; der
 * Durchfluss kann damit nicht über $k_{V,Einsatz} \cdot \sqrt{\Delta p_{reg}/1\,\text{bar}}$
 * steigen – unabhängig davon, wie viel Druck im Netz zur Verfügung steht.
 *
 * Damit der Regler das kann, braucht er auf der Vorderseite zusätzlich den
 * volumenstromabhängigen Druckverlust seines vorgeschalteten Elements
 * (`upstreamKvs`, siehe `valveRequiredUpstreamPressurePa`) – deshalb ist der
 * Durchfluss nur bei ausreichendem Vordruck wirklich begrenzt; sonst gilt die
 * Reihenschaltung aus Einsatz und vorgeschaltetem Element.
 */
export function radiatorRegulatedFlow(data: RadiatorData, roomTemp: number): number | undefined {
  if (data.disabled) return 0;
  const insert = getValveInsert(data.valveType);
  if (!insert || !insert.regulatedDpPa) return undefined;
  return valveRegulatedFlowM3h(insert, data.valvePreset ?? insert.presetCount, valveDeviation(data, roomTemp));
}

/**
 * Volumenstrom [m³/h], den der Heizkörper bei gegebener Raumtemperatur führt.
 *
 * Der verfügbare Differenzdruck wird dabei als konstant angenommen: die
 * Ventilstellung (und damit der kV-Wert) folgt der Raumtemperatur. Das
 * entspricht der Solver-Beziehung $Q = k_V \\cdot \\sqrt{\\Delta p / 1\\,\\text{bar}}$
 * im aktuellen Betriebspunkt und gilt damit auch, wenn das Ventil gerade
 * geschlossen ist (statisch 0 W) – dann interessiert der Fall „Raum kälter".
 *
 * Ein Differenzdruckregler begrenzt den Volumenstrom zusätzlich (siehe
 * {@link radiatorRegulatedFlow}); die Begrenzung gilt auch für die
 * Gleichgewichtstemperatur.
 */
export function radiatorFlowAtRoomTemp(
  data: RadiatorData,
  availablePressurePa: number,
  roomTemp: number,
): number {
  const kV = radiatorValveKv(data, roomTemp);
  const flowM3h = kV * Math.sqrt(Math.max(0, availablePressurePa) / 1e5);
  const capM3h = radiatorRegulatedFlow(data, roomTemp);
  return capM3h === undefined ? flowM3h : Math.min(flowM3h, capM3h);
}

/** Wärmeleistung [W] des Heizkörpers bei gegebener Raumtemperatur (inkl. Ventilstellung). */
export function radiatorHeatAtRoomTemp(
  data: RadiatorData,
  supplyTemp: number,
  availablePressurePa: number,
  roomTemp: number,
): number {
  if (data.disabled) return 0;
  const flowM3h = radiatorFlowAtRoomTemp(data, availablePressurePa, roomTemp);
  return computeRadiatorHeat(flowM3h, supplyTemp, roomTemp, data.nominalPower, data.exponent as number | undefined).heatW;
}

/**
 * Gleichgewichtstemperatur eines Heizkörpers: Raumtemperatur, bei der die
 * Wärmeabgabe den Wärmeverlust deckt – **mit** der Ventilstellung, die sich bei
 * dieser Raumtemperatur einstellt (das Ventil öffnet, wenn der Raum kälter wird).
 *
 * Wichtig: die Größe ist damit unabhängig vom aktuellen Betriebspunkt. Auch bei
 * statisch geschlossenem Ventil (Raum auf Sollwert, 0 W) liefert sie die
 * Temperatur, auf die sich der Raum einpendeln würde.
 */
export function radiatorEquilibriumTemp(
  data: RadiatorData,
  supplyTemp: number,
  availablePressurePa: number,
  outsideTemp: number,
  roomHeatLoss: number,
): number {
  return computeEquilibriumRoomTemp(
    T => radiatorHeatAtRoomTemp(data, supplyTemp, availablePressurePa, T),
    outsideTemp,
    roomHeatLoss,
  );
}

/**
 * Thermostat valve opening: 100% at (target − PB/2), 50% at target, 0% at (target + PB/2).
 * Centring the band at the setpoint lets the system reach a stable equilibrium AT the setpoint.
 *
 * Nur noch für Altdaten ohne Ventileinsatz (`valveType`) verwendet.
 */
export function thermostatPos(data: RadiatorData, roomTemp: number): number {
  const band = data.proportionalBand ?? LEGACY_PROPORTIONAL_BAND_K;
  const safeBand = band > 0 ? band : LEGACY_PROPORTIONAL_BAND_K;
  return Math.min(1, Math.max(0, 0.5 + (data.targetTemp - roomTemp) / safeBand));
}

// ── Tree model ────────────────────────────────────────────────────────────────

interface LeafNode {
  kind: 'leaf';
  nodeId: string;
  R_valve: number;
  /** Volumenstrom-Begrenzung durch einen Differenzdruckregler [m³/h]. */
  regulatedFlowM3h?: number;
}
interface JunctionNode {
  kind: 'junction';
  nodeId: string;
  zetaValue: number;
  kvsR: number;           // Pa/(m³/s)² — quadratic kVs resistance (0 = inactive)
  staticPressurePa: number; // Pa — constant pressure loss (0 = inactive)
  R_parallel: number;     // pre-computed parallel resistance of branches
  R_self: number;         // R_zeta + kvsR
  branches: Branch[];
}
interface Branch {
  edgeId: string;
  R_pipe: number;
  capWh: number; // water thermal mass [Wh/K]
  downstream: LeafNode | JunctionNode;
}

function branchR(b: Branch): number { return b.R_pipe + nodeR(b.downstream); }

function nodeR(n: LeafNode | JunctionNode): number {
  if (n.kind === 'leaf') return n.R_valve;
  return n.R_parallel + n.R_self; // both precomputed in buildSubtree
}

/** Compute the parallel resistance of a set of branches (bottom-up, branches already built). */
function parallelR(branches: Branch[]): number {
  if (branches.length === 0) return 1e30;
  const c = 1 / branches.reduce((sum, b) => sum + 1 / Math.sqrt(branchR(b)), 0);
  return c * c;
}

/** Kontext für den Aufbau des Kunden-Baums (Kantenauswahl kommt aus der Topologie). */
interface TreeCtx {
  nodes: HydraNode[];
  edges: PipeEdgeData[];
  /** Kanten unterhalb des Einspeisers – von `discoverTopology()` ermittelt. */
  treeEdgeIds: Set<string>;
  railOf: (edgeId: string) => PipeRail;
  /**
   * Vom Thermostatfühlkörper wahrgenommene Raumtemperatur (Stellgliedträgheit).
   * Fehlt der Wert, gilt die tatsächliche Raumtemperatur.
   */
  thermostatTemps?: Map<string, number>;
  /**
   * Erzwungene Ventilwiderstände je Heizkörper [Pa/(m³/s)²]. Die
   * Massenbilanz-Iteration setzt sie, solange ein Differenzdruckregler den
   * Volumenstrom begrenzt (siehe `solveHydraulics`).
   */
  valveROverrides?: ReadonlyMap<string, number>;
}

function buildSubtree(
  nodeId: string,
  ctx: TreeCtx,
  temps: Map<string, number>,
  valvePos: Map<string, number> | undefined,
  visited: Set<string>
): LeafNode | JunctionNode | null {
  if (visited.has(nodeId)) return null;
  visited.add(nodeId);
  const node = ctx.nodes.find(n => n.id === nodeId);
  if (!node) return null;

  if (node.type === 'radiator') {
    const d = node.data as RadiatorData;
    const roomTemp = temps.get(nodeId) ?? d.roomStartTemp;
    if (d.disabled) return { kind: 'leaf', nodeId, R_valve: 1e15 };

    const insert = getValveInsert(d.valveType);
    if (insert) {
      // Mit Ventileinsatz bestimmt die Kennlinie den kV-Wert – ausgewertet an der
      // vom Fühlkörper wahrgenommenen Temperatur (Trägheit), nicht am Ist-Wert.
      // Bei dynamischen Ventilen steckt darin der Verlust des Elements vor dem
      // Regler: Er greift genau dann, wenn der Regler nicht regeln kann.
      const sensed = ctx.thermostatTemps?.get(nodeId) ?? roomTemp;
      // Eine von der Massenbilanz-Iteration erzwungene Ventildrosselung
      // (Differenzdruckregler am Anschlag) hat Vorrang vor der Kennlinie.
      const override = ctx.valveROverrides?.get(nodeId);
      return {
        kind: 'leaf',
        nodeId,
        R_valve: override ?? valveKvR(radiatorValveKv(d, sensed)),
        regulatedFlowM3h: radiatorRegulatedFlow(d, sensed),
      };
    }

    // Eine von außen vorgegebene Ventilstellung gilt nur für Altdaten und Bypass.
    const pos = valvePos?.get(nodeId) ?? thermostatPos(d, roomTemp);
    return { kind: 'leaf', nodeId, R_valve: valveR(d.kVs, pos) };
  }
  if (node.type === 'flow-bypass') {
    const d = node.data as FlowBypassData;
    const pos = valvePos?.get(nodeId) ?? 0;
    return { kind: 'leaf', nodeId, R_valve: valveR(d.kVs, pos) };
  }
  if (node.type === 'tee') {
    const teeData = node.data as any;
    // Welche Abgänge zum Vorlaufpfad gehören, entscheidet die Topologie:
    // Rücklaufkanten (z. B. zum Pufferspeicher) sind dort nicht enthalten.
    const outEdges = ctx.edges.filter(e => e.source === nodeId && ctx.treeEdgeIds.has(e.id));
    const branches: Branch[] = [];
    for (const e of outEdges) {
      const d = buildSubtree(e.target, ctx, temps, valvePos, visited);
      if (d) {
        const pd = e.data as PipeData;
        branches.push({ edgeId: e.id, R_pipe: pipeR(pd, ctx.railOf(e.id)), capWh: pipeCapWh(pd, ctx.railOf(e.id)), downstream: d });
      }
    }
    const mode = (teeData.pressureLossMode as string | undefined) ?? 'zeta';
    const zetaValue = (teeData.zetaValue as number | undefined) ?? 0;
    const D_mm = (teeData.pipeInnerDiameterMm as number | undefined) ?? 20;
    const A_junc = Math.PI * ((D_mm / 2) / 1000) ** 2; // m²
    const R_zeta = zetaValue > 0 ? zetaValue * WATER_DENSITY / (2 * A_junc * A_junc) : 0;
    const kvsJunction = teeData.kvsJunction as number | undefined;
    const kvsR = (mode === 'kvs' && kvsJunction && kvsJunction > 0)
      ? 1e5 / Math.pow(kvsJunction / 3600, 2)
      : 0;
    const staticPressurePa = mode === 'static' ? ((teeData.staticPressureLossPa as number | undefined) ?? 0) : 0;
    const R_self = R_zeta + kvsR;
    const R_parallel = parallelR(branches);
    return { kind: 'junction', nodeId, zetaValue, kvsR, staticPressurePa, R_parallel, R_self, branches };
  }
  // buffer (series-return): durchströmtes Gerät – nur bei Fehlverdrahtung im Vorlauf
  if (node.type === 'buffer' && (node.data as BufferData).topology === 'series-return') {
    const outEdges = ctx.edges.filter(e => e.source === nodeId && ctx.treeEdgeIds.has(e.id));
    const branches: Branch[] = [];
    for (const e of outEdges) {
      const d = buildSubtree(e.target, ctx, temps, valvePos, visited);
      if (d) {
        const pd = e.data as PipeData;
        branches.push({ edgeId: e.id, R_pipe: pipeR(pd, ctx.railOf(e.id)), capWh: pipeCapWh(pd, ctx.railOf(e.id)), downstream: d });
      }
    }
    // Als Junction ohne eigenen Zeta-Beitrag behandeln (Durchlauf)
    const R_parallel_buf = parallelR(branches);
    return { kind: 'junction', nodeId, zetaValue: 0, kvsR: 0, staticPressurePa: 0, R_parallel: R_parallel_buf, R_self: 0, branches };
  }
  return null;
}

// ── Primary circuit of a decoupled buffer ────────────────────────────────────

/**
 * Volumenstrom des Erzeuger-/Primärkreises bei entkoppeltem 4-Anschluss-Puffer.
 *
 * Der Primärkreis wird nicht vom Heizkreis-Solver bestimmt, sondern von den
 * Parametern der Erzeugerpumpe:
 *  - Druck-/Kennlinienmodi → Lösung aus Primärkreis-Widerstand und Pumpenkennlinie
 *  - Volumenstrom-Vorgaben → konfigurierter bzw. leistungsproportionaler Wert
 *
 * @param overrideFlowM3h von außen vorgegebener Volumenstrom (z. B. leistungs-
 *   proportional aus dem Simulationsschritt); hat Vorrang vor der Auslegung.
 * @param pumpBoostPercent prozentuale Anhebung des Pumpen-Sollwerts (z. B. während
 *   eines Abtauvorgangs); begrenzt durch die Pumpenkurve, falls diese als Envelope
 *   aktiv ist.
 */
export function solvePrimaryCircuit(
  gd: HeatGeneratorData,
  R_prim: number,
  secondaryFlowM3h: number,
  overrideFlowM3h?: number,
  pumpBoostPercent = 0
): { flowM3h: number; pumpPressurePa: number } {
  const R = Math.max(1, R_prim);
  const mode = gd.pumpMode;
  const boost = 1 + Math.max(0, pumpBoostPercent) / 100;

  if (mode === 'constant-pressure') {
    const target = (gd.pumpConstantPressure ?? (gd.pumpMaxHead ?? 3) * 10000) * boost;
    let dp = target;
    let Q_m3s = Math.sqrt(Math.max(0, target / R));
    if (gd.pumpApplyCurveLimit && gd.pumpMaxHead && gd.pumpMaxPower) {
      const envP = pumpPhysicalMaxHead(gd.pumpMaxHead, gd.pumpMaxPower, Q_m3s * 3600);
      if (envP < target) { dp = envP; Q_m3s = Math.sqrt(Math.max(0, envP / R)); }
    }
    return { flowM3h: Q_m3s * 3600, pumpPressurePa: dp };
  }

  if (mode === 'proportional-pressure') {
    const op = solvePropPressureOperatingPoint(
      (gd.pumpMaxHead ?? 3) * 10000 * boost,
      ((gd.pumpMaxFlow ?? 1) / 3600) * boost,
      R,
      gd.pumpApplyCurveLimit ? (gd.pumpMaxHead ?? 0) : 0,
      gd.pumpApplyCurveLimit ? (gd.pumpMaxPower ?? 0) : 0
    );
    return { flowM3h: op.Q_m3s * 3600, pumpPressurePa: op.pumpPressure };
  }

  // Volumenstrom-Vorgabe: konstant, proportional (Auslegung = Volllast) oder Sekundärkreis
  const flowM3h = (overrideFlowM3h ?? computePrimaryFlow(
    mode, gd.maxPower, gd.maxPower, gd.minPower,
    gd.pumpMinFlow, gd.pumpMaxFlow, gd.pumpConstantFlow, secondaryFlowM3h
  )) * boost;
  const Q_m3s = Math.max(0, flowM3h) / 3600;
  return { flowM3h, pumpPressurePa: R * Q_m3s * Q_m3s };
}

// ── Public types ──────────────────────────────────────────────────────────────

export interface RadiatorFlow {
  nodeId: string;
  flowM3h: number;
  availablePressurePa: number; // pressure available before the valve
  pressureDropPa: number;      // = availablePressurePa for terminal node
  upstreamPipeCapWh: number;   // water thermal mass upstream of this radiator
  returnTemp?: number;
  heatW?: number;              // actual heat output at current conditions
}

export interface HydraulicResult {
  radiatorFlows: RadiatorFlow[];
  edgeFlows: Map<string, number>;         // edgeId → m³/h
  edgePressureDrops: Map<string, number>; // edgeId → Pa (pipe friction only)
  nodePressures: Map<string, number>;     // nodeId → Pa available
  nodeReturnTemps: Map<string, number>;   // nodeId → °C return temperature
  totalFlowM3h: number;
  pumpPressurePa: number;
  /** Volumenstrom des Erzeugerkreises (Primärkreis bei entkoppeltem Puffer) [m³/h]. */
  primaryFlowM3h?: number;
  /** Druck am Erzeugerausgang (Primärpumpe) [Pa]. */
  primaryPumpPressurePa?: number;
  /** Abgeleitete Fluid-Rolle je Kante (`vl` | `rl` | `both`). */
  railByEdge?: Map<string, PipeRail>;
  /** Topologische Auswertung (Ketten, Warnungen) – Grundlage für die Thermik. */
  topology?: TopologyInfo;
  /** Pa consumed by each junction node's own resistance (kVs/static/zeta). Only present when > 0. */
  junctionPressureLosses: Map<string, number>;
  /** Outside temperature used for this solve [°C] – set by the application layer, not the solver. */
  outsideTemp?: number;
  /** Supply temperature used for this solve [°C] – set by the application layer. */
  supplyTempUsed?: number;
  error?: string;
}

// ── Internal traversal state ──────────────────────────────────────────────────

interface SolveState {
  edgeFlows: Map<string, number>;
  edgePressureDrops: Map<string, number>;
  nodePressures: Map<string, number>;
  junctionPressureLosses: Map<string, number>;
  radiatorFlows: RadiatorFlow[];
  supplyTemp: number;
  radiatorTemps: Map<string, number>;
  allNodes: HydraNode[];
}

function distribute(branch: Branch, availDp: number, s: SolveState, accCap: number): void {
  const R = branchR(branch);
  const Q = Math.sqrt(Math.max(0, availDp / R));
  s.edgeFlows.set(branch.edgeId, Q * 3600);
  const dpPipe = branch.R_pipe * Q * Q;
  s.edgePressureDrops.set(branch.edgeId, dpPipe);
  const dpDown = Math.max(0, availDp - dpPipe);
  s.nodePressures.set(branch.downstream.nodeId, dpDown);
  distributeNode(branch.downstream, dpDown, s, accCap + branch.capWh);
}

function distributeNode(
  node: LeafNode | JunctionNode,
  availDp: number,
  s: SolveState,
  accCap: number
): void {
  if (node.kind === 'leaf') {
    let Q = Math.sqrt(Math.max(0, availDp / node.R_valve));
    // Differenzdruckregler: der Durchfluss kann nicht über die Reglergrenze
    // steigen, auch wenn mehr Druck zur Verfügung steht. Der „überschüssige"
    // Druck wird vom Regler abgebaut.
    if (node.regulatedFlowM3h !== undefined && Q * 3600 > node.regulatedFlowM3h) {
      Q = node.regulatedFlowM3h / 3600;
    }
    const flowM3h = Q * 3600;
    let returnTemp: number | undefined;
    let heatW: number | undefined;
    // Only compute heat/return for actual radiator nodes; bypasses pass water through
    const leafNode = s.allNodes.find(n => n.id === node.nodeId);
    if (leafNode?.type === 'radiator') {
      const d = leafNode.data as RadiatorData;
      const roomTemp = s.radiatorTemps.get(node.nodeId) ?? d.roomStartTemp;
      const heat = computeRadiatorHeat(flowM3h, s.supplyTemp, roomTemp, d.nominalPower, (d.exponent as number | undefined));
      returnTemp = heat.returnTemp;
      heatW = heat.heatW;
    }
    returnTemp ??= s.supplyTemp; // bypass / unknown: adiabatic pass-through
    s.radiatorFlows.push({
      nodeId: node.nodeId,
      flowM3h,
      availablePressurePa: availDp,
      pressureDropPa: availDp,
      upstreamPipeCapWh: accCap,
      returnTemp,
      heatW,
    });
    return;
  }
  for (const branch of node.branches) {
    // Compute available Δp for branches after the junction's own losses.
    // kvsR is already in nodeR → Q² = availDp / (R_parallel + R_self)
    // Δp for branches = R_parallel × Q² − staticPressurePa
    let dpForBranches = availDp;
    if (node.R_self !== 0 || node.staticPressurePa !== 0) {
      const R_total = node.R_parallel + node.R_self;
      const Q_sq = R_total > 0 ? availDp / R_total : 0;
      dpForBranches = Math.max(0, node.R_parallel * Q_sq - node.staticPressurePa);
    }
    const junctionDp = availDp - dpForBranches;
    if (junctionDp > 1e-9) s.junctionPressureLosses.set(node.nodeId, junctionDp);
    distribute(branch, dpForBranches, s, accCap);
  }
}

// ── Public API ────────────────────────────────────────────────────────────────

/** Obergrenze der Fixpunkt-Iteration für Differenzdruckregler (dynamische Ventile). */
const MAX_REGULATED_ITERATIONS = 12;
/** Relative Toleranz, ab der die erzwungenen Ventilwiderstände als stabil gelten. */
const REGULATED_R_TOL = 1e-9;
/** Keine erzwungenen Ventilwiderstände (Standardfall ohne Differenzdruckregler). */
const EMPTY_OVERRIDES: ReadonlyMap<string, number> = new Map();

/**
 * Heizkörper mit Differenzdruckregler (dynamisches Ventil) → Daten des Heizkörpers.
 * Nur dann ist die Fixpunkt-Iteration nötig; alle anderen Netze werden wie bisher
 * in einem Durchgang gelöst.
 */
function regulatedRadiators(nodes: HydraNode[]): Map<string, RadiatorData> {
  const map = new Map<string, RadiatorData>();
  for (const n of nodes) {
    if (n.type !== 'radiator') continue;
    const d = n.data as RadiatorData;
    if (d.disabled) continue;
    if (getValveInsert(d.valveType)?.regulatedDpPa) map.set(n.id, d);
  }
  return map;
}

/**
 * Erzwungene Ventilwiderstände aus einem gelösten Zustand bestimmen.
 *
 * Ein Differenzdruckregler lässt höchstens `Q_reg = k_V · √(Δp_reg/1 bar)`
 * durch. Im Solver wird dieser Volumenstrom hart begrenzt (Massenbilanz bleibt
 * damit immer erfüllt); der abgeschnittene Zweig zieht aber weiterhin den
 * Druck, der zu seinem **freien** Volumenstrom gehören würde. Das widerspricht
 * dem übrigen Netz (die Pumpe würde die Verluste der Nachbarzweige „falsch"
 * sehen).
 *
 * Deshalb wird der Zweig im nächsten Durchgang durch einen Widerstand ersetzt,
 * der bei genau dem verfügbaren Druck den Reglervolumenstrom führt – das
 * entspricht einem Netz, in dem der Zweig die Reglermenge zieht und der
 * überschüssige Druck **im Regler** abgebaut wird (also alles oberhalb von
 * Regeldruck + Verlust des vorgeschalteten Elements). Die Iteration wird
 * beendet, sobald sich die Widerstände nicht mehr nennenswert ändern.
 */
function nextValveROverrides(
  result: HydraulicResult,
  regulated: Map<string, RadiatorData>,
  radiatorTemps: Map<string, number>,
  thermostatTemps: Map<string, number> | undefined,
  current: ReadonlyMap<string, number>,
): { next: Map<string, number>; changed: boolean } {
  const next = new Map<string, number>();
  for (const [nodeId, d] of regulated) {
    const roomTemp = radiatorTemps.get(nodeId) ?? d.roomStartTemp;
    const sensed = thermostatTemps?.get(nodeId) ?? roomTemp;
    const capM3h = radiatorRegulatedFlow(d, sensed);
    if (capM3h === undefined || capM3h <= 0) continue;
    const flow = result.radiatorFlows.find(f => f.nodeId === nodeId);
    if (!flow) continue;
    // Nur wenn der Regler greift (bzw. genau an der Grenze liegt), wird gedrosselt.
    if (flow.flowM3h < capM3h - 1e-9) continue;
    const Q = capM3h / 3600;
    next.set(nodeId, flow.availablePressurePa / (Q * Q));
  }

  let changed = next.size !== current.size;
  if (!changed) {
    for (const [nodeId, R] of next) {
      const prev = current.get(nodeId);
      if (prev === undefined || Math.abs(R - prev) > REGULATED_R_TOL * Math.max(R, prev)) {
        changed = true;
        break;
      }
    }
  }
  return { next, changed };
}

/**
 * Hydraulische Lösung des Netzes.
 *
 * Enthält das Netz Ventile mit Differenzdruckregler, wird intern so lange
 * nachiteriert, bis die vom Regler vorgegebenen Volumenströme mit der
 * Druckverteilung des übrigen Netzes zusammenpassen (siehe
 * {@link nextValveROverrides}). Ohne solche Ventile ändert sich nichts – es
 * wird genau ein Durchgang gerechnet.
 */
export function solveHydraulics(
  nodes: HydraNode[],
  edges: PipeEdgeData[],
  radiatorTemps: Map<string, number>,
  options?: {
    supplyTemp?: number;
    valvePositions?: Map<string, number>;
    /**
     * Vom Thermostatfühlkörper wahrgenommene Raumtemperatur je Heizkörper
     * (Stellgliedträgheit). Nur für Heizkörper mit Ventileinsatz relevant;
     * ohne Angabe wird die tatsächliche Raumtemperatur verwendet.
     */
    thermostatTemps?: Map<string, number>;
    generatorFlow?: number; // m³/h – used when heat-generator acts as circuit pump
    /** Anhebung des Erzeugerpumpen-Sollwerts in % (z. B. Abtauvorgang). */
    generatorPumpBoostPercent?: number;
  }
): HydraulicResult {
  const regulated = regulatedRadiators(nodes);
  if (regulated.size === 0) return solveCore(nodes, edges, radiatorTemps, options, EMPTY_OVERRIDES);

  let overrides: ReadonlyMap<string, number> = EMPTY_OVERRIDES;
  let result = solveCore(nodes, edges, radiatorTemps, options, overrides);
  for (let iteration = 0; iteration < MAX_REGULATED_ITERATIONS && !result.error; iteration++) {
    const { next, changed } = nextValveROverrides(
      result, regulated, radiatorTemps, options?.thermostatTemps, overrides);
    if (!changed) break;
    overrides = next;
    result = solveCore(nodes, edges, radiatorTemps, options, overrides);
  }
  return result;
}

/** Einzelner Lösungsdurchgang (ohne Regler-Iteration). */
function solveCore(
  nodes: HydraNode[],
  edges: PipeEdgeData[],
  radiatorTemps: Map<string, number>,
  options: {
    supplyTemp?: number;
    valvePositions?: Map<string, number>;
    /**
     * Vom Thermostatfühlkörper wahrgenommene Raumtemperatur je Heizkörper
     * (Stellgliedträgheit). Nur für Heizkörper mit Ventileinsatz relevant;
     * ohne Angabe wird die tatsächliche Raumtemperatur verwendet.
     */
    thermostatTemps?: Map<string, number>;
    generatorFlow?: number; // m³/h – used when heat-generator acts as circuit pump
    /** Anhebung des Erzeugerpumpen-Sollwerts in % (z. B. Abtauvorgang). */
    generatorPumpBoostPercent?: number;
  } | undefined,
  valveROverrides: ReadonlyMap<string, number>,
): HydraulicResult {
  const supplyTemp = options?.supplyTemp ?? 70;

  // Topologie: Fahrer (Pumpe/Erzeuger), Fluid-Rollen, Vorlauf-/Rücklaufketten.
  // Die Rollen entscheiden, welche Kanten zum Kunden-Baum gehören und wie oft
  // eine Leitungslänge in den Widerstand eingeht (`both` = VL + RL in einer Linie).
  const topology = discoverTopology(nodes, edges);
  const railOf = (edgeId: string): PipeRail => topology.railByEdge.get(edgeId) ?? 'both';
  const edgeById = new Map(edges.map(e => [e.id, e]));

  const pump = nodes.find(n => n.type === 'pump') ?? null;
  const generatorNode = nodes.find(n => n.type === 'heat-generator') ?? null;

  // Einspeiser: bevorzugt Pumpe, sonst Wärmeerzeuger (dessen Pumpe treibt den Kreis)
  const pumpRoot = topology.driverNodeId
    ? nodes.find(n => n.id === topology.driverNodeId) ?? null
    : null;
  if (!pumpRoot) return empty('Keine Pumpe im Netz');

  const pumpOutEdge = topology.supplyEdgeId ? edgeById.get(topology.supplyEdgeId) : undefined;
  if (!pumpOutEdge) return empty('Pumpe nicht verbunden');

  const ctx: TreeCtx = { nodes, edges, treeEdgeIds: topology.treeEdgeIds, railOf, thermostatTemps: options?.thermostatTemps, valveROverrides };
  const downstream = buildSubtree(
    pumpOutEdge.target, ctx, radiatorTemps,
    options?.valvePositions, new Set()
  );
  if (!downstream) return empty('Unvollständiges Rohrnetz (Junction ohne Abgänge?)');

  const mainPd = pumpOutEdge.data as PipeData;
  const R_main = pipeR(mainPd, railOf(pumpOutEdge.id));
  const mainCap = pipeCapWh(mainPd, railOf(pumpOutEdge.id));

  /** Summe der Widerstände explizit verdrahteter Geräteleitungen. */
  const chainR = (edgeIds: string[]): number => edgeIds.reduce((sum, edgeId) => {
    const e = edgeById.get(edgeId);
    return e ? sum + pipeR(e.data as PipeData, railOf(edgeId)) : sum;
  }, 0);

  // Gesamtwiderstand des betrachteten Kreises: VL-Zuführung + Kunden-Baum + RL-Kette
  const R_series = R_main
    + chainR(topology.vlUpstreamEdgeIds)
    + chainR(topology.rlChainEdgeIds);
  const R_system = R_series + nodeR(downstream);

  let Q_total: number, pumpPressure: number;
  if (pump) {
    const pd = pump.data as PumpData;
    const envelopeEnabled = !!(pd.applyCurveLimit);
    if (pd.mode === 'constant-pressure') {
      const desiredP = pd.constantPressure;
      Q_total = Math.sqrt(Math.max(0, desiredP / R_system));
      if (envelopeEnabled) {
        const envP = pumpPhysicalMaxHead(pd.maxHead, pd.maxPower, Q_total * 3600);
        if (envP < desiredP) {
          const op = solvePumpOperatingPoint(pd, R_system);
          Q_total = op.Q_m3s; pumpPressure = op.pumpPressure;
        } else { pumpPressure = desiredP; }
      } else { pumpPressure = desiredP; }
    } else if (pd.mode === 'constant-flow') {
      Q_total = pd.constantFlow / 3600;
      const desiredP = R_system * Q_total * Q_total;
      if (envelopeEnabled) {
        const envP = pumpPhysicalMaxHead(pd.maxHead, pd.maxPower, pd.constantFlow);
        if (envP < desiredP) {
          const op = solvePumpOperatingPoint(pd, R_system);
          Q_total = op.Q_m3s; pumpPressure = op.pumpPressure;
        } else { pumpPressure = desiredP; }
      } else { pumpPressure = desiredP; }
    } else if (pd.mode === 'proportional-pressure') {
      const maxP = pd.maxHead * 10000;
      const Q_design = pd.constantFlow / 3600;
      const op = solvePropPressureOperatingPoint(
        maxP, Q_design, R_system,
        envelopeEnabled ? pd.maxHead : 0,
        envelopeEnabled ? pd.maxPower : 0
      );
      Q_total = op.Q_m3s; pumpPressure = op.pumpPressure;
    } else {
      // efficiency-curve: curve IS the operating mode
      const result = solvePumpOperatingPoint(pd, R_system);
      Q_total = result.Q_m3s; pumpPressure = result.pumpPressure;
    }
  } else {
    // heat-generator as pump
    const gd = generatorNode?.data as any;
    const pumpMode = gd?.pumpMode as string | undefined;
    const boost = 1 + Math.max(0, options?.generatorPumpBoostPercent ?? 0) / 100;
    if (pumpMode === 'constant-pressure') {
      const pressurePa = ((gd?.pumpConstantPressure as number) ?? (gd?.pumpMaxHead as number ?? 3) * 10000) * boost;
      pumpPressure = pressurePa;
      Q_total = Math.sqrt(Math.max(0, pumpPressure / R_system));
      if (gd?.pumpApplyCurveLimit && gd?.pumpMaxHead && gd?.pumpMaxPower) {
        const envP = pumpPhysicalMaxHead(gd.pumpMaxHead as number, gd.pumpMaxPower as number, Q_total * 3600);
        if (envP < pressurePa) {
          Q_total = Math.sqrt(Math.max(0, envP / R_system));
          pumpPressure = envP;
        }
      }
    } else if (pumpMode === 'proportional-pressure') {
      const maxP = ((gd?.pumpMaxHead as number) ?? 3) * 10000 * boost;
      const Q_design = (((gd?.pumpMaxFlow as number) ?? 1) / 3600) * boost;
      const op = solvePropPressureOperatingPoint(
        maxP, Q_design, R_system,
        gd?.pumpApplyCurveLimit ? (gd.pumpMaxHead as number) : 0,
        gd?.pumpApplyCurveLimit ? (gd.pumpMaxPower as number) : 0
      );
      Q_total = op.Q_m3s; pumpPressure = op.pumpPressure;
    } else {
      const genDefaultFlow = (gd?.pumpConstantFlow as number) ?? 0.5;
      Q_total = ((options?.generatorFlow ?? genDefaultFlow) * boost) / 3600;
      pumpPressure = R_system * Q_total * Q_total;
    }
  }

  const s: SolveState = {
    edgeFlows: new Map(),
    edgePressureDrops: new Map(),
    nodePressures: new Map(),
    junctionPressureLosses: new Map(),
    radiatorFlows: [],
    supplyTemp,
    radiatorTemps,
    allNodes: nodes,
  };

  const dpMain = R_main * Q_total * Q_total;
  s.edgeFlows.set(pumpOutEdge.id, Q_total * 3600);
  s.edgePressureDrops.set(pumpOutEdge.id, dpMain);
  s.nodePressures.set(pumpRoot.id, pumpPressure);
  s.nodePressures.set(downstream.nodeId, Math.max(0, pumpPressure - dpMain));

  // Geräteleitungen führen denselben Volumenstrom: Anzeigewerte für VL-Kette
  // (oberhalb des Einspeisers) und RL-Kette (Reihenpuffer bzw. Primärseite).
  for (const edgeId of [...topology.vlUpstreamEdgeIds, ...topology.rlChainEdgeIds]) {
    const e = edgeById.get(edgeId);
    if (!e) continue;
    s.edgeFlows.set(edgeId, Q_total * 3600);
    s.edgePressureDrops.set(edgeId, pipeR(e.data as PipeData, railOf(edgeId)) * Q_total * Q_total);
  }

  // Zulauf des Einspeisers (z. B. Mock-Wärmequelle): nur Anzeige, nicht Teil von R_system
  const driverInEdge = edges.find(e => e.target === pumpRoot.id);
  if (driverInEdge && !s.edgeFlows.has(driverInEdge.id)) {
    s.edgeFlows.set(driverInEdge.id, Q_total * 3600);
    s.edgePressureDrops.set(driverInEdge.id, pipeR(driverInEdge.data as PipeData, railOf(driverInEdge.id)) * Q_total * Q_total);
  }

  // Der Kunden-Baum wird mit dem Druck versorgt, der nach **allen in Reihe
  // liegenden** Anteilen übrig bleibt (Hauptleitung, VL-Zuführung, RL-Kette).
  // Wird die RL-Kette hier nicht abgezogen, ziehen die Parallelzweige zusammen
  // mehr Volumenstrom als der Kreis führt – die Verteilung erzeugt dann Masse
  // und damit Energie (sichtbar als große Wasserbilanz-Abweichung).
  distributeNode(downstream, Math.max(0, pumpPressure - R_series * Q_total * Q_total), s, mainCap);

  // ── Entkoppelter Erzeuger-/Primärkreis (4-Anschluss-Puffer) ──────────────
  // Der Primärkreis wird von der Erzeugerpumpe getrieben; sein Volumenstrom ist
  // unabhängig vom Heizkreis und wird hier sichtbar gemacht (Kanten + Druck).
  let primaryFlowM3h: number | undefined;
  let primaryPumpPressurePa: number | undefined;
  if (topology.primaryEdgeIds.length > 0 && generatorNode) {
    const gd = generatorNode.data as HeatGeneratorData;
    const solved = solvePrimaryCircuit(
      gd, chainR(topology.primaryEdgeIds), Q_total * 3600, options?.generatorFlow,
      options?.generatorPumpBoostPercent ?? 0);
    primaryFlowM3h = solved.flowM3h;
    primaryPumpPressurePa = solved.pumpPressurePa;
    const Q_prim = Math.max(0, solved.flowM3h) / 3600;
    for (const edgeId of topology.primaryEdgeIds) {
      const e = edgeById.get(edgeId);
      if (!e) continue;
      s.edgeFlows.set(edgeId, solved.flowM3h);
      s.edgePressureDrops.set(edgeId, pipeR(e.data as PipeData, railOf(edgeId)) * Q_prim * Q_prim);
    }
    s.nodePressures.set(generatorNode.id, solved.pumpPressurePa);
  }

  // ── Rücklaufleitungen des Kundenkreises (Anzeige) ────────────────────────
  // Gezeichnete Rücklaufrohre (z. B. Heizkörper → Rücklauf-Sammler → Puffer)
  // führen dieselben Ströme wie die zugehörigen Vorlaufzweige. Sie werden von
  // den Blättern rückwärts aufsummiert, damit die Rohre Werte anzeigen.
  {
    const isPrimary = (edgeId: string) => topology.primaryEdgeIds.includes(edgeId);
    const returnEdges = edges.filter(e =>
      railOf(e.id) === 'rl' && !s.edgeFlows.has(e.id) && !isPrimary(e.id)
    );
    if (returnEdges.length > 0) {
      const leafFlow = new Map(s.radiatorFlows.map(f => [f.nodeId, f.flowM3h]));
      const incoming = new Map<string, PipeEdgeData[]>();
      for (const e of returnEdges) {
        const list = incoming.get(e.target) ?? [];
        list.push(e);
        incoming.set(e.target, list);
      }
      const memo = new Map<string, number>();
      const outflowOf = (nodeId: string): number => {
        const cached = memo.get(nodeId);
        if (cached !== undefined) return cached;
        memo.set(nodeId, 0); // Zyklusschutz
        let q = leafFlow.get(nodeId) ?? 0;
        for (const e of incoming.get(nodeId) ?? []) q += outflowOf(e.source);
        memo.set(nodeId, q);
        return q;
      };
      for (const e of returnEdges) {
        const flowM3h = outflowOf(e.source);
        const Q = flowM3h / 3600;
        s.edgeFlows.set(e.id, flowM3h);
        s.edgePressureDrops.set(e.id, pipeR(e.data as PipeData, railOf(e.id)) * Q * Q);
      }
    }
  }

  // Backwards pass: propagate return temperatures from leaves to root
  const nodeReturnTemps = new Map<string, number>();
  const circuitReturnTemp = computeReturnTemps(downstream, s.radiatorFlows, s.edgeFlows, nodeReturnTemps);
  if (circuitReturnTemp != null) {
    nodeReturnTemps.set(pumpRoot.id, circuitReturnTemp);
    const srcEdge = edges.find(e => e.target === pumpRoot.id);
    if (srcEdge) nodeReturnTemps.set(srcEdge.source, circuitReturnTemp);
  }

  return {
    radiatorFlows: s.radiatorFlows,
    edgeFlows: s.edgeFlows,
    edgePressureDrops: s.edgePressureDrops,
    nodePressures: s.nodePressures,
    junctionPressureLosses: s.junctionPressureLosses,
    nodeReturnTemps,
    totalFlowM3h: Q_total * 3600,
    pumpPressurePa: pumpPressure,
    primaryFlowM3h,
    primaryPumpPressurePa,
    railByEdge: topology.railByEdge,
    topology,
  };
}

/** Backwards pass: flow-weighted mixing of return temperatures from leaves up to root. */
function computeReturnTemps(
  node: LeafNode | JunctionNode,
  radiatorFlows: RadiatorFlow[],
  edgeFlows: Map<string, number>,
  out: Map<string, number>
): number | undefined {
  if (node.kind === 'leaf') {
    const T = radiatorFlows.find(r => r.nodeId === node.nodeId)?.returnTemp;
    if (T != null) out.set(node.nodeId, T);
    return T;
  }
  let totalQ = 0, weightedSum = 0;
  for (const branch of node.branches) {
    const T = computeReturnTemps(branch.downstream, radiatorFlows, edgeFlows, out);
    const Q = edgeFlows.get(branch.edgeId) ?? 0;
    if (T != null) { weightedSum += T * Q; totalQ += Q; }
  }
  const T_mix = totalQ > 1e-9 ? weightedSum / totalQ : node.branches[0] ? computeReturnTemps(node.branches[0].downstream, radiatorFlows, edgeFlows, new Map()) : undefined;
  if (T_mix != null) out.set(node.nodeId, T_mix);
  return T_mix;
}

function empty(error: string): HydraulicResult {
  return {
    radiatorFlows: [],
    edgeFlows: new Map(),
    edgePressureDrops: new Map(),
    nodePressures: new Map(),
    junctionPressureLosses: new Map(),
    nodeReturnTemps: new Map(),
    totalFlowM3h: 0,
    pumpPressurePa: 0,
    error,
  };
}
