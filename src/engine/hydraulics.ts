import type { HydraNode, PipeEdgeData, PipeData, PipeRail, RadiatorData, PumpData, BufferData, FlowBypassData, HeatGeneratorData, MixerData, ValveControl, RtbData, PumpCurvePoint } from '../types';
import { computeEquilibriumRoomTemp } from './thermodynamics';
import { computeEmitterHeat } from './emitter';
import { floorParams, floorPartOf, hasReturnFloor } from './floorHeating';
import {
  pumpPhysicalMaxHead, pumpEnvelope, intersectPumpEnvelope, normalizePumpCurve, type PumpEnvelope,
} from './pumpCurve';
import { discoverTopology, type TopologyInfo } from './topology';
import { computePrimaryFlow } from './bufferStorage';
import {
  getValveInsert, LEGACY_PROPORTIONAL_BAND_K,
  valveKvsAt, valveRegulatedFlowM3h, valveRelativeOpening,
} from '../utils/valveInserts';
import { fittingSettingKv } from '../utils/fittings';

// ── Physical constants ────────────────────────────────────────────────────────

const WATER_DENSITY = 975; // kg/m³ at ~65 °C
const LAMBDA = 0.03; // fixed Darcy friction factor (turbulent, smooth pipes)
const RHO_CP = 975 * 4180; // J/(m³·K)

// ── Pump characteristic curve ────────────────────────────────────────────────

export { pumpPhysicalMaxHead };

/** Kennlinie einer Pumpe (Herstellerkennlinie oder Näherung aus Förderhöhe/Leistung). */
export function pumpNodeEnvelope(pd: PumpData): PumpEnvelope | undefined {
  return pumpEnvelope(pd.maxHead, pd.maxPower, pd.curvePoints);
}

/**
 * Kennlinie der Erzeugerpumpe – nur wenn die Begrenzung aktiv ist
 * (`pumpApplyCurveLimit`). Herstellerkennlinie vor Näherung.
 */
export function generatorPumpEnvelope(gd: HeatGeneratorData | undefined): PumpEnvelope | undefined {
  if (!gd?.pumpApplyCurveLimit) return undefined;
  return pumpEnvelope(gd.pumpMaxHead, gd.pumpMaxPower, gd.pumpCurvePoints);
}

/** Maximale Förderhöhe [m]: Nullförderhöhe der Herstellerkennlinie, sonst die Eingabe. */
function effectiveMaxHead_m(maxHead_m: number | undefined, curve: PumpCurvePoint[] | undefined, fallback: number): number {
  const c = normalizePumpCurve(curve);
  return c ? c[0].headPa / 10000 : (maxHead_m ?? fallback);
}

// ── Pump operating point solvers ─────────────────────────────────────────────

/** Kennlinien-Betrieb: Schnittpunkt Pumpenkennlinie ∩ Anlagenkennlinie. */
function solvePumpOperatingPoint(pumpData: PumpData, R_system: number): { Q_m3s: number; pumpPressure: number } {
  if (normalizePumpCurve(pumpData.curvePoints)) {
    return intersectPumpEnvelope(pumpNodeEnvelope(pumpData)!, R_system);
  }
  // Parabel-Näherung: bisherige Fixpunktiteration (Ergebnisse alter Projekte bleiben identisch)
  const head = (q: number) => pumpPhysicalMaxHead(pumpData.maxHead, pumpData.maxPower, q);
  let Q = pumpData.maxPower / (pumpData.maxHead * 10000);
  for (let iter = 0; iter < 50; iter++) {
    const p_available = head(Q * 3600);
    const Q_new = Math.sqrt(Math.max(0, p_available / R_system));
    if (Math.abs(Q_new - Q) < Math.max(1e-10, 1e-6 * Q)) return { Q_m3s: Q_new, pumpPressure: p_available };
    Q = Q_new;
  }
  return { Q_m3s: Q, pumpPressure: head(Q * 3600) };
}

/**
 * Volumenstrom-Vorgabe mit Kennlinie als Grenze: reicht die Förderhöhe für
 * Δp = R·Q² nicht, stellt sich der Schnittpunkt ein.
 */
function capFlowByEnvelope(
  env: PumpEnvelope | undefined, R_system: number, Q_m3s: number,
): { Q_m3s: number; pumpPressure: number } {
  const needed = R_system * Q_m3s * Q_m3s;
  if (!env || env.headPa(Q_m3s * 3600) >= needed) return { Q_m3s, pumpPressure: needed };
  return intersectPumpEnvelope(env, R_system);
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
  envelopeMaxPower_W = 0,
  envelope?: PumpEnvelope,
): { Q_m3s: number; pumpPressure: number } {
  const env = envelope
    ?? (envelopeMaxHead_m > 0 && envelopeMaxPower_W > 0 ? pumpEnvelope(envelopeMaxHead_m, envelopeMaxPower_W) : undefined);
  let Q = Math.min(Q_design_m3s * 0.5, Math.sqrt(maxHead_Pa / Math.max(1, R_system)));
  for (let iter = 0; iter < 60; iter++) {
    const qRatio = Math.min(1, Q / Math.max(1e-9, Q_design_m3s));
    const Dp_set = maxHead_Pa * (0.5 + 0.5 * qRatio);
    const Dp_env = env ? env.headPa(Q * 3600) : Infinity;
    const Dp = Math.min(Dp_set, Dp_env);
    const Q_new = Math.sqrt(Math.max(0, Dp / R_system));
    if (Math.abs(Q_new - Q) < 1e-9) { Q = Q_new; break; }
    Q = 0.5 * Q + 0.5 * Q_new;
  }
  const qRatio = Math.min(1, Q / Math.max(1e-9, Q_design_m3s));
  const Dp_set = maxHead_Pa * (0.5 + 0.5 * qRatio);
  const Dp_env = env ? env.headPa(Q * 3600) : Infinity;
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
  const R = (LAMBDA * (L / d) + zeta) * WATER_DENSITY / (2 * A * A);
  // Strangregulierventil: einmal je Leitung
  const kvBal = fittingSettingKv(data.balancingValve);
  return kvBal !== undefined ? R + valveKvR(kvBal) : R;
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

/**
 * Widerstand eines dicht geschlossenen Ventils [Pa/(m³/s)²] – entspricht
 * `valveKvR(0)` (kV-Untergrenze 1e-9), praktisch kein Durchfluss.
 */
const CLOSED_R = valveKvR(0);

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
export function radiatorValveKv(data: RadiatorData, roomTemp: number, actuatorPos?: number): number {
  const control = valveControlOf(data);
  if (control !== 'thermostat') {
    return radiatorValveOpenKv(data) * switchedValvePos(data, roomTemp, actuatorPos);
  }
  const insert = getValveInsert(data.valveType);
  const deviation = valveDeviation(data, roomTemp);
  if (insert) return valveKvsAt(insert, data.valvePreset ?? insert.presetCount, deviation);
  return Math.max(0, data.kVs) * thermostatPos(data, roomTemp);
}

/** Regelart des Ventils (Standard: Thermostatkopf). */
export function valveControlOf(data: RadiatorData): ValveControl {
  return data.valveControl ?? 'thermostat';
}

/** Standard-Schaltdifferenz des Raumthermostats [K]. */
export const DEFAULT_THERMOSTAT_HYSTERESIS_K = 0.5;
/** Standard-Laufzeit eines thermischen Stellantriebs [s]. */
export const DEFAULT_ACTUATOR_RUN_TIME_S = 180;

/**
 * kV-Wert [m³/h] des vollständig geöffneten Ventils: mit Ventileinsatz der
 * Voll-offen-Wert der eingestellten Voreinstellung, sonst `kVs`.
 * Maßgebend bei Stellantrieb (auf/zu) und bei ungeregeltem Betrieb.
 */
export function radiatorValveOpenKv(data: RadiatorData): number {
  const insert = getValveInsert(data.valveType);
  if (insert) return valveKvsAt(insert, data.valvePreset ?? insert.presetCount, insert.fullOpenDeviationK);
  return Math.max(0, data.kVs);
}

/**
 * Stellung 0..1 eines geschalteten (auf/zu) bzw. ungeregelten Ventils.
 *
 * - `open`: immer 1
 * - `on-off`: Stellung des Stellantriebs aus der Simulation; ohne Vorgabe
 *   (statischer Abgleich) offen, solange der Raum unter dem Sollwert liegt.
 */
export function switchedValvePos(data: RadiatorData, roomTemp: number, actuatorPos?: number): number {
  if (valveControlOf(data) === 'open') return 1;
  if (actuatorPos !== undefined) return Math.min(1, Math.max(0, actuatorPos));
  return roomTemp < data.targetTemp ? 1 : 0;
}

/**
 * Widerstand [Pa/(m³/s)²] des Fußbodenheizkreises (Rohrschlange inkl.
 * Anbindung) – auch der Rücklauf-Fußbodenheizung eines Heizkörpers; 0 bei
 * reinen Heizkörpern. Liegt in Reihe zum Ventil.
 */
export function emitterLoopR(data: RadiatorData): number {
  const floor = floorPartOf(data);
  if (!floor) return 0;
  const p = floorParams(floor);
  return pipeR({ length: p.loopLengthM, innerDiameter: p.loopInnerDiameterMm } as PipeData, 'vl');
}

/** Aktiver Rücklauftemperaturbegrenzer der Rücklauf-Fußbodenheizung (sonst `undefined`). */
export function rtbOf(data: RadiatorData): RtbData | undefined {
  if (!hasReturnFloor(data)) return undefined;
  const rtb = data.returnFloor?.rtb;
  return rtb?.enabled ? rtb : undefined;
}

/**
 * Öffnung 0..1 des RTB bei gegebener (gefühlter) Rücklauftemperatur:
 * proportional, offen unterhalb `setpoint − pBand/2`, zu oberhalb `setpoint + pBand/2`.
 */
export function rtbOpening(rtb: RtbData, returnTemp: number): number {
  const band = rtb.pBandK > 0 ? rtb.pBandK : 2;
  return Math.min(1, Math.max(0, 0.5 + (rtb.setpoint - returnTemp) / band));
}

/** Widerstand [Pa/(m³/s)²] der Rücklaufverschraubung (0 ohne). */
export function lockshieldR(data: RadiatorData): number {
  const kv = fittingSettingKv(data.lockshield);
  return kv !== undefined ? valveKvR(kv) : 0;
}

/**
 * Reihenwiderstand hinter dem Heizkörperventil [Pa/(m³/s)²]: Heizkreisrohr der
 * Fußbodenheizung + Rücklaufverschraubung + RTB (bei Stellung `rtbPos`, Standard voll offen).
 */
export function emitterSeriesR(data: RadiatorData, rtbPos = 1): number {
  const rtb = rtbOf(data);
  let R = emitterLoopR(data) + lockshieldR(data);
  if (rtb) {
    const kv = Math.max(0, rtb.kvs) * Math.min(1, Math.max(0, rtbPos));
    R += kv > 0 ? valveKvR(kv) : CLOSED_R;
  }
  return R;
}

/**
 * Relative Ventilöffnung 0..1 (Anzeige).
 *
 * Mit Ventileinsatz: auf den voll-offen-kV-Wert der eingestellten Voreinstellung
 * bezogen (ΔT ≥ 4 K ⇒ 1). Ohne Ventileinsatz: linearer Hub aus dem
 * Proportionalbereich (früheres Verhalten).
 */
export function radiatorValveOpening(data: RadiatorData, roomTemp: number, actuatorPos?: number): number {
  if (valveControlOf(data) !== 'thermostat') return switchedValvePos(data, roomTemp, actuatorPos);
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
export function radiatorRegulatedFlow(data: RadiatorData, roomTemp: number, actuatorPos?: number): number | undefined {
  if (data.disabled) return 0;
  const insert = getValveInsert(data.valveType);
  if (!insert || !insert.regulatedDpPa) return undefined;
  const preset = data.valvePreset ?? insert.presetCount;
  if (valveControlOf(data) !== 'thermostat') {
    // Geschaltetes Ventil: Reglergrenze bei voll geöffnetem Einsatz × Hub
    const full = valveRegulatedFlowM3h(insert, preset, insert.fullOpenDeviationK) ?? 0;
    return full * switchedValvePos(data, roomTemp, actuatorPos);
  }
  return valveRegulatedFlowM3h(insert, preset, valveDeviation(data, roomTemp));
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
  rtbPos = 1,
): number {
  const kV = radiatorValveKv(data, roomTemp);
  const dp = Math.max(0, availablePressurePa);
  // Ventil und (bei Fußbodenheizung) Heizkreisrohr bzw. RTB liegen in Reihe
  const R = kV > 0 ? valveKvR(kV) + emitterSeriesR(data, rtbPos) : Infinity;
  const flowM3h = Number.isFinite(R) ? Math.sqrt(dp / R) * 3600 : 0;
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
  const rtb = rtbOf(data);
  if (!rtb) {
    const flowM3h = radiatorFlowAtRoomTemp(data, availablePressurePa, roomTemp);
    // Stationär: an den Raum abgegebene Leistung (Fußbodenheizung: Estrich im Gleichgewicht)
    return computeEmitterHeat(data, flowM3h, supplyTemp, roomTemp).roomHeatW;
  }
  // RTB: Stellung und Rücklauftemperatur hängen voneinander ab (Fixpunkt)
  const pos = solveRtbPosition(rtb, p => {
    const flow = radiatorFlowAtRoomTemp(data, availablePressurePa, roomTemp, p);
    return computeEmitterHeat(data, flow, supplyTemp, roomTemp).returnTemp;
  });
  const flowM3h = radiatorFlowAtRoomTemp(data, availablePressurePa, roomTemp, pos);
  return computeEmitterHeat(data, flowM3h, supplyTemp, roomTemp).roomHeatW;
}

/**
 * Stationäre RTB-Stellung: Stellung p, bei der die Öffnung zur sich einstellenden
 * Rücklauftemperatur passt – `p = rtbOpening(T_RL(p))`. Die rechte Seite steigt
 * mit p (mehr Durchfluss ⇒ wärmerer Rücklauf ⇒ weniger Öffnung) monoton
 * fallend, die Lösung ist eindeutig und wird per Bisektion gefunden.
 */
export function solveRtbPosition(rtb: RtbData, returnTempAt: (pos: number) => number): number {
  const g = (p: number) => rtbOpening(rtb, returnTempAt(p)) - p;
  if (g(1) >= 0) return 1;
  let lo = 0, hi = 1;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (g(mid) > 0) lo = mid; else hi = mid;
    if (hi - lo < 1e-5) break;
  }
  return (lo + hi) / 2;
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
  /** RTB-Stellungen je Heizkörper (fehlt = voll offen). */
  rtbPositions?: ReadonlyMap<string, number>;
  /** Mischerkreise, die beim Aufbau gefunden wurden (Primär-Blatt + Sekundärbaum). */
  mixers: MixerCircuit[];
  /** > 0, solange der Aufbau unterhalb eines Mischers läuft. */
  mixerDepth: number;
}

/** Mischerkreis im Baum: primärseitig ein Blatt, sekundärseitig ein eigener Baum. */
interface MixerCircuit {
  nodeId: string;
  data: MixerData;
  /** Primärseite: Mischventil, Volumenstrom auf den Bedarf begrenzt. */
  leaf: LeafNode;
  /** Sekundärseite: von der Mischerpumpe getriebener Kreis. */
  secondary: JunctionNode;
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

    // Reihenwiderstand: Heizkreisrohr (Fußbodenheizung) + RTB in seiner Stellung
    const loopR = emitterSeriesR(d, ctx.rtbPositions?.get(nodeId) ?? 1);
    if (valveControlOf(d) !== 'thermostat') {
      // Stellantrieb (auf/zu) oder ungeregelt: Stellung aus der Simulation
      // (`valvePositions`), sonst statisch aus der Raumtemperatur.
      const pos = switchedValvePos(d, roomTemp, valvePos?.get(nodeId));
      const kv = radiatorValveOpenKv(d) * pos;
      const override = ctx.valveROverrides?.get(nodeId);
      return {
        kind: 'leaf',
        nodeId,
        R_valve: override ?? (kv > 0 ? valveKvR(kv) + loopR : CLOSED_R),
        regulatedFlowM3h: radiatorRegulatedFlow(d, roomTemp, pos),
      };
    }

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
        R_valve: override ?? (valveKvR(radiatorValveKv(d, sensed)) + loopR),
        regulatedFlowM3h: radiatorRegulatedFlow(d, sensed),
      };
    }

    // Eine von außen vorgegebene Ventilstellung gilt nur für Altdaten und Bypass.
    const pos = valvePos?.get(nodeId) ?? thermostatPos(d, roomTemp);
    return { kind: 'leaf', nodeId, R_valve: valveR(d.kVs, pos) + loopR };
  }
  if (node.type === 'mixer') {
    const outEdges = ctx.edges.filter(e => e.source === nodeId && ctx.treeEdgeIds.has(e.id));
    ctx.mixerDepth++;
    const branches: Branch[] = [];
    for (const e of outEdges) {
      const d = buildSubtree(e.target, ctx, temps, valvePos, visited);
      if (d) {
        const pd = e.data as PipeData;
        branches.push({ edgeId: e.id, R_pipe: pipeR(pd, ctx.railOf(e.id)), capWh: pipeCapWh(pd, ctx.railOf(e.id)), downstream: d });
      }
    }
    ctx.mixerDepth--;
    const secondary: JunctionNode = {
      kind: 'junction', nodeId, zetaValue: 0, kvsR: 0, staticPressurePa: 0,
      R_parallel: parallelR(branches), R_self: 0, branches,
    };
    // Mischer hinter einem Mischer: nur Durchleitung (siehe Topologie-Warnung)
    if (ctx.mixerDepth > 0) return secondary;
    const md = node.data as MixerData;
    const leaf: LeafNode = {
      kind: 'leaf', nodeId,
      R_valve: ctx.valveROverrides?.get(nodeId) ?? valveKvR(Math.max(0.01, md.valveKvs ?? 2.5)),
    };
    ctx.mixers.push({ nodeId, data: md, leaf, secondary });
    return leaf;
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

  const env = generatorPumpEnvelope(gd);
  const maxHead_m = effectiveMaxHead_m(gd.pumpMaxHead, gd.pumpCurvePoints, 3);

  if (mode === 'constant-pressure') {
    const target = (gd.pumpConstantPressure ?? maxHead_m * 10000) * boost;
    let dp = target;
    let Q_m3s = Math.sqrt(Math.max(0, target / R));
    if (env) {
      const envP = env.headPa(Q_m3s * 3600);
      if (envP < target) ({ Q_m3s, pumpPressure: dp } = intersectPumpEnvelope(env, R));
    }
    return { flowM3h: Q_m3s * 3600, pumpPressurePa: dp };
  }

  if (mode === 'proportional-pressure') {
    const op = solvePropPressureOperatingPoint(
      maxHead_m * 10000 * boost,
      ((gd.pumpMaxFlow ?? 1) / 3600) * boost,
      R, 0, 0, env,
    );
    return { flowM3h: op.Q_m3s * 3600, pumpPressurePa: op.pumpPressure };
  }

  // Volumenstrom-Vorgabe: konstant, proportional (Auslegung = Volllast) oder Sekundärkreis
  const flowM3h = (overrideFlowM3h ?? computePrimaryFlow(
    mode, gd.maxPower, gd.maxPower, gd.minPower,
    gd.pumpMinFlow, gd.pumpMaxFlow, gd.pumpConstantFlow, secondaryFlowM3h
  )) * boost;
  // Mit Kennlinie: der vorgegebene Volumenstrom ist nur erreichbar, wenn die
  // Förderhöhe reicht – sonst stellt sich der Schnittpunkt ein.
  const op = capFlowByEnvelope(env, R, Math.max(0, flowM3h) / 3600);
  return { flowM3h: op.Q_m3s * 3600, pumpPressurePa: op.pumpPressure };
}

// ── Public types ──────────────────────────────────────────────────────────────

export interface RadiatorFlow {
  nodeId: string;
  flowM3h: number;
  availablePressurePa: number; // pressure available before the valve
  pressureDropPa: number;      // = availablePressurePa for terminal node
  upstreamPipeCapWh: number;   // water thermal mass upstream of this radiator
  returnTemp?: number;
  heatW?: number;              // actual heat output at current conditions (water side)
  /** An den Raum abgegebene Leistung [W] (Fußbodenheizung: ≠ heatW, Estrich puffert). */
  roomHeatW?: number;
  /** Vorlauftemperatur am Eintritt dieses Verbrauchers [°C] (hinter einem Mischer: Mischtemperatur). */
  supplyTemp?: number;
  /** Fußbodenheizung: Estrichtemperatur [°C]. */
  screedTemp?: number;
  /** Fußbodenheizung: Oberflächentemperatur [°C]. */
  surfaceTemp?: number;
  /** Rücklauf-Fußbodenheizung: Heizkörperrücklauf = Vorlauf der Fläche [°C]. */
  radiatorReturnTemp?: number;
  /** Rücklauf-Fußbodenheizung: Leistung des Heizkörpers allein [W] (Rest: Fläche). */
  radiatorHeatW?: number;
  /** RTB-Stellung 0..1 (nur mit aktivem RTB). */
  rtbPos?: number;
  /** Volumenstrom-Grenze eines Differenzdruckreglers bzw. Mischerbedarfs [m³/h]. */
  regulatedFlowM3h?: number;
  /** Mischerkreis, in dem der Verbraucher liegt (fehlt = Hauptkreis). */
  circuitId?: string;
}

/** Ergebnis eines Mischerkreises. */
export interface MixerResult {
  nodeId: string;
  /** Primärvorlauf am Mischer [°C]. */
  primarySupplyTemp: number;
  /** Gemischte Vorlauftemperatur des Sekundärkreises [°C]. */
  supplyTemp: number;
  /** Soll-Vorlauftemperatur [°C]. */
  targetTemp: number;
  /** Rücklauftemperatur des Sekundärkreises [°C] (geht auch in den Primärrücklauf). */
  returnTemp: number;
  /** Aus dem Primärkreis gezogener Volumenstrom [m³/h]. */
  primaryFlowM3h: number;
  /** Volumenstrom der Mischerpumpe [m³/h]. */
  secondaryFlowM3h: number;
  /** Tatsächlicher Primäranteil Q_prim / Q_sek (0..1). */
  primaryFraction: number;
  /** Vorgegebener Primäranteil (Mischerstellung) 0..1. */
  valvePos: number;
  /** Förderdruck der Mischerpumpe [Pa]. */
  pumpPressurePa: number;
  /** An die Sekundärseite übertragene Leistung [W]. */
  heatW: number;
}

/** Zustand eines Mischers aus der Simulation. */
export interface MixerState {
  /** Mischerstellung = gewünschter Primäranteil 0..1. */
  valvePos: number;
  /** Rücklauftemperatur des Sekundärkreises aus dem letzten Schritt [°C]. */
  returnTemp?: number;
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
  /** Mischerkreise (Betriebspunkt). */
  mixers?: MixerResult[];
  /** Kante im Verbraucherbaum → Knoten-IDs der Endverbraucher dahinter. */
  edgeLeaves?: Map<string, string[]>;
  /** Kante im Verbraucherbaum → Differenzdruck am Kantenanfang [Pa]. */
  edgeHeads?: Map<string, number>;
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
  /** Estrichtemperaturen der Fußbodenheizungen (Simulation); fehlt = stationär. */
  screedTemps?: Map<string, number>;
  /** Mischerkreis, der gerade verteilt wird. */
  circuitId?: string;
  /** RTB-Stellungen (fehlt = voll offen). */
  rtbPositions?: ReadonlyMap<string, number>;
  /** Kante → Knoten-IDs der Endverbraucher (Heizkörper, Mischer) dahinter. */
  edgeLeaves?: Map<string, string[]>;
  /** Kante → Differenzdruck am Anfang der Kante (Leitung + alles dahinter) [Pa]. */
  edgeHeads?: Map<string, number>;
}

/** IDs aller Endverbraucher (Blätter) eines Teilbaums. */
function leafIds(n: LeafNode | JunctionNode, out: string[] = []): string[] {
  if (n.kind === 'leaf') out.push(n.nodeId);
  else for (const b of n.branches) leafIds(b.downstream, out);
  return out;
}

function distribute(branch: Branch, availDp: number, s: SolveState, accCap: number): void {
  const R = branchR(branch);
  const Q = Math.sqrt(Math.max(0, availDp / R));
  s.edgeFlows.set(branch.edgeId, Q * 3600);
  s.edgeLeaves?.set(branch.edgeId, leafIds(branch.downstream));
  s.edgeHeads?.set(branch.edgeId, availDp);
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
    let roomHeatW: number | undefined;
    let screedTemp: number | undefined;
    let surfaceTemp: number | undefined;
    let radiatorReturnTemp: number | undefined;
    let radiatorHeatW: number | undefined;
    let rtbPos: number | undefined;
    // Only compute heat/return for actual radiator nodes; bypasses pass water through
    const leafNode = s.allNodes.find(n => n.id === node.nodeId);
    if (leafNode?.type === 'radiator') {
      const d = leafNode.data as RadiatorData;
      const roomTemp = s.radiatorTemps.get(node.nodeId) ?? d.roomStartTemp;
      const heat = computeEmitterHeat(d, flowM3h, s.supplyTemp, roomTemp, s.screedTemps?.get(node.nodeId));
      returnTemp = heat.returnTemp;
      heatW = heat.heatW;
      roomHeatW = heat.roomHeatW;
      screedTemp = heat.screedTemp;
      surfaceTemp = heat.surfaceTemp;
      radiatorReturnTemp = heat.radiatorReturnTemp;
      radiatorHeatW = heat.radiatorHeatW;
      if (rtbOf(d)) rtbPos = s.rtbPositions?.get(node.nodeId) ?? 1;
    }
    returnTemp ??= s.supplyTemp; // bypass / mixer / unknown: adiabatic pass-through (Mischer: später gesetzt)
    s.radiatorFlows.push({
      nodeId: node.nodeId,
      flowM3h,
      availablePressurePa: availDp,
      pressureDropPa: availDp,
      upstreamPipeCapWh: accCap,
      returnTemp,
      heatW,
      roomHeatW,
      supplyTemp: s.supplyTemp,
      screedTemp,
      surfaceTemp,
      radiatorReturnTemp,
      radiatorHeatW,
      rtbPos,
      regulatedFlowM3h: node.regulatedFlowM3h,
      circuitId: s.circuitId,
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
export function regulatedRadiators(nodes: HydraNode[]): Map<string, RadiatorData> {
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
  current: ReadonlyMap<string, number>,
): { next: Map<string, number>; changed: boolean } {
  const next = new Map<string, number>();
  for (const flow of result.radiatorFlows) {
    const nodeId = flow.nodeId;
    const capM3h = flow.regulatedFlowM3h;
    if (capM3h === undefined || capM3h < 0) continue;
    // Grenze 0 (geschlossener Mischer): Zweig zu
    if (capM3h === 0) { next.set(nodeId, CLOSED_R); continue; }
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
    /** Estrichtemperaturen der Fußbodenheizungen (Simulation); fehlt = stationär. */
    screedTemps?: Map<string, number>;
    /** Mischerstellungen (Simulation); fehlt = ideal geregelt (statischer Abgleich). */
    mixerStates?: Map<string, MixerState>;
    /**
     * RTB-Stellungen je Heizkörper (Simulation). Fehlt die Angabe, wird die
     * stationäre Stellung iterativ bestimmt (statischer Abgleich).
     */
    rtbPositions?: Map<string, number>;
  }
): HydraulicResult {
  const rtbNodes = nodes.filter(n => n.type === 'radiator' && !(n.data as RadiatorData).disabled
    && rtbOf(n.data as RadiatorData));
  if (rtbNodes.length === 0 || options?.rtbPositions) {
    return solveWithOverrides(nodes, edges, radiatorTemps, options);
  }
  return solveStaticRtb(nodes, edges, radiatorTemps, options ?? {}, rtbNodes.map(n => n.id));
}

/**
 * Statischer Abgleich mit RTB: Die Stellung jedes RTB hängt an der
 * Rücklauftemperatur seiner Fläche, die wiederum vom Durchfluss abhängt.
 * Gedämpfte Fixpunkt-Iteration über das ganze Netz (die Dämpfung wird je RTB
 * halbiert, sobald die Korrektur das Vorzeichen wechselt).
 */
function solveStaticRtb(
  nodes: HydraNode[],
  edges: PipeEdgeData[],
  radiatorTemps: Map<string, number>,
  options: NonNullable<Parameters<typeof solveHydraulics>[3]>,
  rtbIds: string[],
): HydraulicResult {
  const pos = new Map(rtbIds.map(id => [id, 1]));
  const damping = new Map(rtbIds.map(id => [id, 0.5]));
  const lastStep = new Map<string, number>();
  let result = solveWithOverrides(nodes, edges, radiatorTemps, { ...options, rtbPositions: pos });
  for (let iter = 0; iter < 80 && !result.error; iter++) {
    let maxStep = 0;
    for (const id of rtbIds) {
      const d = nodes.find(n => n.id === id)!.data as RadiatorData;
      const flow = result.radiatorFlows.find(f => f.nodeId === id);
      if (!flow || flow.returnTemp === undefined) continue;
      const target = rtbOpening(rtbOf(d)!, flow.returnTemp);
      const step = target - pos.get(id)!;
      const prev = lastStep.get(id);
      if (prev !== undefined && prev * step < 0) damping.set(id, damping.get(id)! * 0.5);
      lastStep.set(id, step);
      const next = Math.min(1, Math.max(0, pos.get(id)! + damping.get(id)! * step));
      maxStep = Math.max(maxStep, Math.abs(next - pos.get(id)!));
      pos.set(id, next);
    }
    if (maxStep < 1e-5) break;
    result = solveWithOverrides(nodes, edges, radiatorTemps, { ...options, rtbPositions: pos });
  }
  return result;
}

/** Lösung mit Nachiteration volumenstrombegrenzter Zweige (Differenzdruckregler, Mischer). */
function solveWithOverrides(
  nodes: HydraNode[],
  edges: PipeEdgeData[],
  radiatorTemps: Map<string, number>,
  options: Parameters<typeof solveHydraulics>[3],
): HydraulicResult {
  let overrides: ReadonlyMap<string, number> = EMPTY_OVERRIDES;
  let result = solveCore(nodes, edges, radiatorTemps, options, overrides);
  // Nachiteration nur, wenn ein Zweig volumenstrombegrenzt ist
  // (Differenzdruckregler oder Mischer-Primärseite)
  if (!result.radiatorFlows.some(f => f.regulatedFlowM3h !== undefined)) return result;
  for (let iteration = 0; iteration < MAX_REGULATED_ITERATIONS && !result.error; iteration++) {
    const { next, changed } = nextValveROverrides(result, overrides);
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
    screedTemps?: Map<string, number>;
    mixerStates?: Map<string, MixerState>;
    rtbPositions?: Map<string, number>;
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

  const ctx: TreeCtx = {
    nodes, edges, treeEdgeIds: topology.treeEdgeIds, railOf,
    thermostatTemps: options?.thermostatTemps, valveROverrides,
    rtbPositions: options?.rtbPositions,
    mixers: [], mixerDepth: 0,
  };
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
    const env = envelopeEnabled ? pumpNodeEnvelope(pd) : undefined;
    const pdMaxHead_m = effectiveMaxHead_m(pd.maxHead, pd.curvePoints, 6);
    if (pd.mode === 'constant-pressure') {
      const desiredP = pd.constantPressure;
      Q_total = Math.sqrt(Math.max(0, desiredP / R_system));
      if (env) {
        const envP = env.headPa(Q_total * 3600);
        if (envP < desiredP) {
          const op = solvePumpOperatingPoint(pd, R_system);
          Q_total = op.Q_m3s; pumpPressure = op.pumpPressure;
        } else { pumpPressure = desiredP; }
      } else { pumpPressure = desiredP; }
    } else if (pd.mode === 'constant-flow') {
      Q_total = pd.constantFlow / 3600;
      const desiredP = R_system * Q_total * Q_total;
      if (env) {
        const envP = env.headPa(pd.constantFlow);
        if (envP < desiredP) {
          const op = solvePumpOperatingPoint(pd, R_system);
          Q_total = op.Q_m3s; pumpPressure = op.pumpPressure;
        } else { pumpPressure = desiredP; }
      } else { pumpPressure = desiredP; }
    } else if (pd.mode === 'proportional-pressure') {
      const maxP = pdMaxHead_m * 10000;
      const Q_design = pd.constantFlow / 3600;
      const op = solvePropPressureOperatingPoint(maxP, Q_design, R_system, 0, 0, env);
      Q_total = op.Q_m3s; pumpPressure = op.pumpPressure;
    } else {
      // efficiency-curve: curve IS the operating mode
      const result = solvePumpOperatingPoint(pd, R_system);
      Q_total = result.Q_m3s; pumpPressure = result.pumpPressure;
    }
  } else {
    // heat-generator as pump
    const gd = generatorNode?.data as HeatGeneratorData | undefined;
    const pumpMode = gd?.pumpMode as string | undefined;
    const boost = 1 + Math.max(0, options?.generatorPumpBoostPercent ?? 0) / 100;
    const env = generatorPumpEnvelope(gd);
    const genMaxHead_m = effectiveMaxHead_m(gd?.pumpMaxHead, gd?.pumpCurvePoints, 3);
    if (pumpMode === 'constant-pressure') {
      const pressurePa = (gd?.pumpConstantPressure ?? genMaxHead_m * 10000) * boost;
      pumpPressure = pressurePa;
      Q_total = Math.sqrt(Math.max(0, pumpPressure / R_system));
      if (env && env.headPa(Q_total * 3600) < pressurePa) {
        ({ Q_m3s: Q_total, pumpPressure } = intersectPumpEnvelope(env, R_system));
      }
    } else if (pumpMode === 'proportional-pressure') {
      const maxP = genMaxHead_m * 10000 * boost;
      const Q_design = ((gd?.pumpMaxFlow ?? 1) / 3600) * boost;
      const op = solvePropPressureOperatingPoint(maxP, Q_design, R_system, 0, 0, env);
      Q_total = op.Q_m3s; pumpPressure = op.pumpPressure;
    } else {
      // Volumenstrom-Vorgabe; mit Kennlinie nur, soweit die Förderhöhe reicht
      const genDefaultFlow = gd?.pumpConstantFlow ?? 0.5;
      const op = capFlowByEnvelope(env, R_system, ((options?.generatorFlow ?? genDefaultFlow) * boost) / 3600);
      Q_total = op.Q_m3s; pumpPressure = op.pumpPressure;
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
    screedTemps: options?.screedTemps,
    rtbPositions: options?.rtbPositions,
    edgeLeaves: new Map(),
    edgeHeads: new Map(),
  };

  // ── Mischerkreise, Teil 1: Bedarf der Primärseite ────────────────────────
  // Die Sekundärseite hängt hydraulisch nicht am Primärkreis (eigene Pumpe,
  // Beimischung). Der Primärzweig des Mischers zieht höchstens den Anteil des
  // Sekundärstroms, der zum Erreichen der Soll-Vorlauftemperatur nötig ist.
  const mixerOps = ctx.mixers.map(m => {
    const op = mixerPumpOperatingPoint(m);
    const state = options?.mixerStates?.get(m.nodeId);
    let valvePos: number;
    let returnGuess: number;
    if (state) {
      valvePos = Math.min(1, Math.max(0, state.valvePos));
      returnGuess = state.returnTemp ?? Math.min(supplyTemp, m.data.targetTemp);
    } else {
      // Statischer Abgleich: ideal geregelter Mischer (Fixpunkt über den Rücklauf)
      const ideal = idealMixerFixpoint(m, op, supplyTemp, s);
      valvePos = ideal.valvePos;
      returnGuess = ideal.returnTemp;
    }
    const demandM3h = valvePos * op.flowM3h;
    if (demandM3h <= 1e-9) {
      // Mischer zu: kein Primärstrom. Der Gesamtwiderstand oben enthält den
      // Zweig noch offen – die Grenze 0 lässt die Nachiteration ihn schon beim
      // Aufbau des Baums schließen (sonst fördert die Pumpe ins Leere).
      m.leaf.R_valve = CLOSED_R;
      m.leaf.regulatedFlowM3h = 0;
    } else m.leaf.regulatedFlowM3h = demandM3h;
    return { m, op, valvePos, returnGuess };
  });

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

  // ── Mischerkreise, Teil 2: Sekundärkreis mit dem tatsächlichen Primärstrom ─
  const mixerResults: MixerResult[] = [];
  for (const { m, op, valvePos, returnGuess } of mixerOps) {
    const prim = s.radiatorFlows.find(f => f.nodeId === m.nodeId);
    if (!prim) continue;
    const T_VL = prim.supplyTemp ?? supplyTemp;
    const fraction = op.flowM3h > 1e-9 ? Math.min(1, prim.flowM3h / op.flowM3h) : 0;
    const solved = mixerFixpoint(m, op, T_VL, () => fraction, returnGuess, s, prim.upstreamPipeCapWh);
    // Statischer Abgleich ohne Sekundärdurchfluss (alle Kreise zu): der ideal
    // geregelte Mischer liefert, sobald wieder Wasser fließt, seinen Sollwert
    // (höchstens den Primärvorlauf). Ohne diese Festlegung stünde hier die
    // Rücklauftemperatur – Gleichgewichtstemperaturen und Auslegung der Kreise
    // dahinter würden mit einem Vorlauf gerechnet, den es nie gibt.
    if (!options?.mixerStates && op.flowM3h <= 1e-6) {
      const T_set = Math.min(m.data.targetTemp, T_VL);
      solved.supplyTemp = T_set;
      for (const rf of solved.state.radiatorFlows) rf.supplyTemp = T_set;
    }
    // Sekundärergebnis übernehmen
    const sec = solved.state;
    for (const [k, v] of sec.edgeFlows) s.edgeFlows.set(k, v);
    for (const [k, v] of sec.edgePressureDrops) s.edgePressureDrops.set(k, v);
    for (const [k, v] of sec.nodePressures) s.nodePressures.set(k, v);
    for (const [k, v] of sec.junctionPressureLosses) s.junctionPressureLosses.set(k, v);
    s.radiatorFlows.push(...sec.radiatorFlows);
    prim.returnTemp = solved.returnTemp;
    const heatW = (op.flowM3h / 3600) * RHO_CP * (solved.supplyTemp - solved.returnTemp);
    mixerResults.push({
      nodeId: m.nodeId,
      primarySupplyTemp: T_VL,
      supplyTemp: solved.supplyTemp,
      targetTemp: m.data.targetTemp,
      returnTemp: solved.returnTemp,
      primaryFlowM3h: prim.flowM3h,
      secondaryFlowM3h: op.flowM3h,
      primaryFraction: fraction,
      valvePos,
      pumpPressurePa: op.pumpPressurePa,
      heatW,
    });
  }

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
  for (const m of ctx.mixers) computeReturnTemps(m.secondary, s.radiatorFlows, s.edgeFlows, nodeReturnTemps);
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
    mixers: mixerResults.length > 0 ? mixerResults : undefined,
    edgeLeaves: s.edgeLeaves,
    edgeHeads: s.edgeHeads,
  };
}

// ── Mischerkreis ─────────────────────────────────────────────────────────────

/** Betriebspunkt der Mischerpumpe am Sekundärkreis. */
function mixerPumpOperatingPoint(m: MixerCircuit): { flowM3h: number; pumpPressurePa: number } {
  const R = m.secondary.branches.length > 0 ? m.secondary.R_parallel : Infinity;
  if (!Number.isFinite(R) || R <= 0) return { flowM3h: 0, pumpPressurePa: 0 };
  const d = m.data;
  if (d.pumpMode === 'constant-flow') {
    const Q = Math.max(0, d.pumpFlow ?? 0) / 3600;
    return { flowM3h: Q * 3600, pumpPressurePa: R * Q * Q };
  }
  if (d.pumpMode === 'proportional-pressure') {
    const op = solvePropPressureOperatingPoint(
      Math.max(0, d.pumpMaxHead ?? 4) * 10000, Math.max(1e-6, d.pumpFlow ?? 0.6) / 3600, R);
    return { flowM3h: op.Q_m3s * 3600, pumpPressurePa: op.pumpPressure };
  }
  const p = Math.max(0, d.pumpPressure ?? 20000);
  return { flowM3h: Math.sqrt(p / R) * 3600, pumpPressurePa: p };
}

/** Sekundärkreis bei gegebener Mischtemperatur verteilen (in einen eigenen Zustand). */
function runSecondary(
  m: MixerCircuit,
  op: { flowM3h: number; pumpPressurePa: number },
  mixTemp: number,
  parent: SolveState,
  accCap: number,
): { state: SolveState; returnTemp: number } {
  const st: SolveState = {
    edgeFlows: new Map(), edgePressureDrops: new Map(), nodePressures: new Map(),
    junctionPressureLosses: new Map(), radiatorFlows: [],
    supplyTemp: mixTemp, radiatorTemps: parent.radiatorTemps, allNodes: parent.allNodes,
    screedTemps: parent.screedTemps, circuitId: m.nodeId, rtbPositions: parent.rtbPositions,
    edgeLeaves: parent.edgeLeaves,
    edgeHeads: parent.edgeHeads,
  };
  distributeNode(m.secondary, op.pumpPressurePa, st, accCap);
  let q = 0, qt = 0;
  for (const f of st.radiatorFlows) {
    if (f.flowM3h <= 1e-12 || f.returnTemp === undefined) continue;
    q += f.flowM3h; qt += f.flowM3h * f.returnTemp;
  }
  return { state: st, returnTemp: q > 1e-12 ? qt / q : mixTemp };
}

/** Primäranteil, mit dem die Soll-Vorlauftemperatur genau erreicht wird (0..1). */
export function idealMixerFraction(primarySupply: number, target: number, secondaryReturn: number): number {
  const span = primarySupply - secondaryReturn;
  if (span <= 1e-6) return 1; // Primärvorlauf nicht wärmer als der Rücklauf: voll auf
  return Math.min(1, Math.max(0, (target - secondaryReturn) / span));
}

/**
 * Thermischer Fixpunkt des Mischerkreises: Mischtemperatur und Sekundärrücklauf
 * hängen gegenseitig voneinander ab
 * ($T_{mix} = T_{RL} + r\,(T_{VL} - T_{RL})$, $T_{RL} = f(T_{mix})$).
 * Die Iteration ist eine Kontraktion (Faktor < 1 − r) und konvergiert schnell.
 */
function mixerFixpoint(
  m: MixerCircuit,
  op: { flowM3h: number; pumpPressurePa: number },
  primarySupply: number,
  fractionOf: (returnTemp: number) => number,
  returnGuess: number,
  parent: SolveState,
  accCap: number,
): { state: SolveState; returnTemp: number; supplyTemp: number; fraction: number } {
  let T_RL = Math.min(returnGuess, primarySupply);
  let run: ReturnType<typeof runSecondary> | undefined;
  let mix = primarySupply;
  let r = 0;
  for (let i = 0; i < 40; i++) {
    r = fractionOf(T_RL);
    mix = op.flowM3h > 1e-9 ? T_RL + r * (primarySupply - T_RL) : primarySupply;
    run = runSecondary(m, op, mix, parent, accCap);
    const delta = Math.abs(run.returnTemp - T_RL);
    T_RL = run.returnTemp;
    if (delta < 0.002) break;
  }
  return { state: run!.state, returnTemp: T_RL, supplyTemp: mix, fraction: r };
}

/** Ideal geregelter Mischer (statischer Abgleich): Stellung, die genau den Sollwert liefert. */
function idealMixerFixpoint(
  m: MixerCircuit,
  op: { flowM3h: number; pumpPressurePa: number },
  primarySupply: number,
  parent: SolveState,
): { valvePos: number; returnTemp: number } {
  const target = m.data.targetTemp;
  const solved = mixerFixpoint(
    m, op, primarySupply,
    T_RL => idealMixerFraction(primarySupply, target, T_RL),
    Math.min(primarySupply, target) - 5, parent, 0);
  return { valvePos: solved.fraction, returnTemp: solved.returnTemp };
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
