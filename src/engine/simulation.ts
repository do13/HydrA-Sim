import {
  solveHydraulics, rtbOf, rtbOpening, solveRtbPosition, emitterSeriesR, radiatorValveOpening, valveControlOf, idealMixerFraction,
  DEFAULT_THERMOSTAT_HYSTERESIS_K, DEFAULT_ACTUATOR_RUN_TIME_S, type MixerState,
} from './hydraulics';
import { getExternalHeatPowerAtTime } from './thermodynamics';
import { computeEmitterHeat } from './emitter';
import { floorParams, floorPartOf } from './floorHeating';
import { discoverTopology } from './topology';
import { groupRooms, syncRoomFields } from './rooms';
import {
  stepBuffer, generatorOutletTemp,
  getGeneratorSensorTemp, computeVariablePower, isLockoutActive,
  computePrimaryFlow, stepBufferSeries, getDefrostState, type DefrostPhase,
  DEFAULT_MAX_POWER_STEP_PERCENT_PER_MIN,
} from './bufferStorage';
import type {
  HydraNode, PipeEdgeData, GlobalParams, SourceData, RadiatorData,
  HeatGeneratorData, BufferData, FlowBypassData, MixerData,
} from '../types';

// ── Public types ──────────────────────────────────────────────────────────────

export interface SimDataPoint {
  time: number;
  radiators: {
    nodeId: string;
    label: string;
    roomTemp: number;
    heatW: number;
    flowM3h: number;
    valvePos: number;
    returnTemp: number;
    availablePressurePa: number;
    /** An den Raum abgegebene Leistung [W] (Fußbodenheizung: Estrich puffert die Differenz zu heatW). */
    roomHeatW: number;
    /** Vorlauftemperatur am Verbraucher [°C] (hinter einem Mischer: Mischtemperatur). */
    supplyTemp: number;
    /** Fußbodenheizung: Estrichtemperatur [°C]. */
    screedTemp?: number;
    /** Fußbodenheizung: Oberflächentemperatur [°C]. */
    surfaceTemp?: number;
    /** Rücklauf-Fußbodenheizung: Heizkörperrücklauf = Vorlauf der Fläche [°C]. */
    radiatorReturnTemp?: number;
    /** Rücklauf-Fußbodenheizung: Leistung des Heizkörpers allein [W]. */
    radiatorHeatW?: number;
    /** RTB-Stellung 0..1. */
    rtbPos?: number;
    /** Raumthermostat (auf/zu): fordert gerade Wärme an. */
    callForHeat?: boolean;
    /** Mischerkreis, in dem der Verbraucher liegt (fehlt = Hauptkreis). */
    circuitId?: string;
  }[];
  /** Mischerkreise. */
  mixers?: {
    nodeId: string;
    label: string;
    supplyTemp: number;
    targetTemp: number;
    returnTemp: number;
    primarySupplyTemp: number;
    primaryFlowM3h: number;
    secondaryFlowM3h: number;
    valvePos: number;
    heatW: number;
    pumpPressurePa: number;
  }[];
  bypasses: {
    nodeId: string;
    label: string;
    flowM3h: number;
    valvePos: number;
  }[];
  totalFlowM3h: number;
  /** Vorlauftemperatur am Eintritt des Heizkreises [°C]. */
  supplyTemp: number;
  /** Gemischte Rücklauftemperatur des Heizkreises [°C]. */
  returnTemp: number;
  hydraulic: {
    edgeFlows: Record<string, number>;
    edgePressureDrops: Record<string, number>;
    nodePressures: Record<string, number>;
    nodeReturnTemps: Record<string, number>;
    pumpPressurePa: number;
  };
  buffer?: {
    layerTemps: number[];
    topTemp: number;
    bottomTemp: number;
    generatorPowerW: number;
    generatorPowerPercent: number;
    primaryFlowM3h: number;
    /** Volumenstrom, der den Erzeuger tatsächlich durchströmt [m³/h]. */
    generatorFlowM3h?: number;
    /**
     * Temperatur am Erzeuger-Eintritt (Primärrücklauf).
     * Bei Pufferbetrieb ist das der **Pufferboden** – der Heizkreisrücklauf wird
     * im Puffer hochgemischt und ist deshalb kälter als der Erzeuger-Rücklauf.
     */
    generatorReturnTemp?: number;
    /** Temperatur am Erzeuger-Austritt (Primärvorlauf) [°C]. */
    generatorSupplyTemp?: number;
    generatorOn: boolean;
    sensorTemp: number;
    lockoutActive: boolean;
    /** Läuft gerade ein Abtauvorgang (Pause oder Entzug)? */
    defrostActive?: boolean;
    /** Phase des Abtauvorgangs, falls aktiv. */
    defrostPhase?: DefrostPhase;
  };
  vlrlTemps: {
    vlTemp: number;
    rlTemp: number;
  };
}

export type SimulationResult = SimDataPoint[];

const MAX_STEPS = 5000;

/** Complete energy balance over the whole simulation, tracking every sink. */
export interface EnergyBalance {
  // Water side: generatorHeat = radiatorHeat + bufferLoss + bufferStorage + pipeStorage
  generatorHeatWh: number;   // ∫ generator power dt
  radiatorHeatWh: number;    // ∫ radiator heat output dt (into rooms)
  bufferLossWh: number;      // ∫ UA × (T_buffer_avg − T_ambient) dt
  bufferStorageWh: number;   // ΔE of buffer water (positive = charged)
  pipeStorageWh: number;     // ΔE of water in pipes (positive = heated up)
  /** ΔE des Estrichs der Fußbodenheizungen (positiv = aufgeheizt). */
  screedStorageWh: number;
  waterSideResidualWh: number; // should be ≈ 0; nonzero indicates numerical drift
  /** ∫ Wärmeentzug durch Abtauvorgänge dt (positiv = dem Wasser entzogen). */
  defrostExtractWh: number;
  // Room side: radiatorHeat + externalHeat = envelopeLoss + roomStorage
  externalHeatWh: number;    // ∫ external heat sources dt (Fremdwärme)
  envelopeLossWh: number;    // ∫ Σ roomHeatLoss × (T_room − T_out) dt (actual demand)
  roomStorageWh: number;     // Σ C_room × ΔT_room
  roomSideResidualWh: number; // should be ≈ 0
}

export interface RunSimResult {
  result: SimulationResult;
  truncated: boolean;
  error?: string;
  balance?: EnergyBalance;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Volume-flow-weighted average return temperature from all radiators [°C]. */
function avgReturnTemp(
  radData: SimDataPoint['radiators'],
  fallback: number
): number {
  const totalFlow = radData.reduce((s, r) => s + r.flowM3h, 0);
  if (totalFlow < 1e-9) return fallback;
  return radData.reduce((s, r) => s + r.returnTemp * r.flowM3h, 0) / totalFlow;
}

/**
 * Rücklauftemperatur des Hauptkreises bei Mischerkreisen: Verbraucher, die
 * direkt am Hauptkreis hängen, und der Primärrücklauf jedes Mischers
 * (= Sekundärrücklauf), gewichtet mit dem Primärvolumenstrom.
 */
function primaryReturnTemp(
  flows: import('./hydraulics').RadiatorFlow[],
  radData: SimDataPoint['radiators'],
  nodes: HydraNode[],
  fallback: number,
): number {
  let q = 0, qt = 0;
  for (const f of flows) {
    if (f.circuitId) continue;
    const type = nodes.find(n => n.id === f.nodeId)?.type;
    let T: number | undefined;
    if (type === 'radiator') T = radData.find(r => r.nodeId === f.nodeId)?.returnTemp;
    else if (type === 'mixer') T = f.returnTemp;
    if (T === undefined || f.flowM3h <= 0) continue;
    q += f.flowM3h; qt += f.flowM3h * T;
  }
  return q > 1e-9 ? qt / q : fallback;
}

/** Calculate total external heat power [W] for a radiator from all assigned external heat sources. */
function getTotalExternalHeatPower(
  radiatorData: RadiatorData,
  globalParams: GlobalParams,
  timeSeconds: number
): number {
  const sourceIds = radiatorData.externalHeatSourceIds ?? [];
  let totalPowerW = 0;
  for (const sourceId of sourceIds) {
    const source = globalParams.externalHeatSources.find(s => s.id === sourceId);
    if (source) {
      totalPowerW += getExternalHeatPowerAtTime(source, timeSeconds);
    }
  }
  return totalPowerW;
}

// ── Main simulation ───────────────────────────────────────────────────────────

export function runSimulation(
  inputNodes: HydraNode[],
  edges: PipeEdgeData[],
  globalParams: GlobalParams
): RunSimResult {
  // Heizflächen mit demselben Raumnamen: gleiche Raumdaten, ein Raumzustand
  const nodes = syncRoomFields(inputNodes);
  const roomIndex = groupRooms(nodes);
  const radiatorNodes = nodes.filter(n => n.type === 'radiator');
  if (radiatorNodes.length === 0) return { result: [], truncated: false, error: 'Keine Heizkörper im Netz' };

  // ── Node detection ────────────────────────────────────────────────────────
  const newBufNode    = nodes.find(n => n.type === 'buffer');
  const genNode       = nodes.find(n => n.type === 'heat-generator');
  const sourceNode    = nodes.find(n => n.type === 'source');
  const bypassNodes   = nodes.filter(n => n.type === 'flow-bypass');

  const newBufData    = newBufNode?.data as BufferData | undefined;
  const genData       = genNode?.data as HeatGeneratorData | undefined;

  const isParallelBuf  = !!newBufData && newBufData.topology === 'parallel';
  const isSeriesBuf    = !!newBufData && newBufData.topology === 'series-return';
  const hasBuffer      = !!newBufData;
  const fixedSupplyTemp = (sourceNode?.data as SourceData)?.supplyTemp ?? 70;

  // ── Buffer state ──────────────────────────────────────────────────────────
  const bufLayers   = newBufData?.bufferLayers ?? 0;
  const bufInitTemp = newBufData?.bufferInitTemp ?? 40;
  const bufVolume   = newBufData?.bufferVolume ?? 200;
  const bufHeatLoss = newBufData?.bufferHeatLoss ?? 5;
  const bufTurb     = newBufData?.turbulenceFactor ?? 0.02;
  const bufferTemps: number[] = bufLayers > 0 ? Array(bufLayers).fill(bufInitTemp) : [];

  const bufCfg = {
    volume: bufVolume / 1000,
    nLayers: bufLayers,
    diameter: Math.sqrt(bufVolume / 1000 / (Math.PI * 2)),
    heatLossUA: bufHeatLoss,
    ambientTemp: globalParams.outsideTemp + 20,
    turbulenceFactor: bufTurb,
  };

  // ── Topologie (Phase 15): Rollen und Rücklaufkette ────────────────────────
  const topo = discoverTopology(nodes, edges);
  /** Geräte der Rücklaufkette (z. B. Reihenpuffer) in Strömungsrichtung. */
  const rlChain = topo.rlChain;
  /** Liegt ein Reihenpuffer tatsächlich im Rücklauf dieses Kreises? */
  const seriesBufInReturn = rlChain.some(s => s.type === 'buffer');
  /** Entkoppelter Erzeuger-/Primärkreis (4-Anschluss-Puffer vorhanden)? */
  const decoupledPrimary = topo.primaryEdgeIds.length > 0;

  // ── Generator state ───────────────────────────────────────────────────────
  let generatorOn      = false;
  let generatorPowerW  = 0;
  let generatorIntegral = 0; // accumulated error integral for PI controller [K·s]
  let primaryFlowM3h   = genData?.pumpConstantFlow ?? 0.6;
  // Startwert des Erzeuger-Eintritts: Pufferkopf bzw. feste Quelle; ein direkt
  // angeschlossener Erzeuger (ohne Puffer und Wärmequelle) startet auf seinem
  // Sollwert – sonst läge der erste Vorlauf auf dem Quellen-Standardwert (70 °C).
  let T_gen_inlet = bufLayers > 0
    ? bufferTemps[bufferTemps.length - 1]
    : !sourceNode && genData?.targetTemp != null ? genData.targetTemp : fixedSupplyTemp;
  // Bypass control uses heating-circuit-only flow (radiators, no bypass) to avoid self-oscillation
  let lastHeatingFlowM3h = primaryFlowM3h;
  // Tatsächlicher Volumenstrom des hydraulischen Kreises (Ergebnis des Solvers).
  // In Ein-Kreis-Schaltungen ist er identisch mit dem Erzeuger-Volumenstrom, in
  // Schaltungen mit Puffer/Weiche unterscheidet er sich davon.
  let loopFlowM3h = primaryFlowM3h;

  // ── Supply temperature getter ─────────────────────────────────────────────
  const RHO_CP_WATER = 975 * 4180;
  /**
   * Vorlauftemperatur des Heizkreises.
   *
   * Wichtig (Phase 15): Der Temperaturhub des Erzeugers wird mit dem
   * **tatsächlichen Kreislaufvolumenstrom** gerechnet, nicht mit der
   * Pumpenvorgabe. Bei entkoppelten Kreisen (Parallelpuffer) liefert der
   * Pufferkopf die Vorlauftemperatur.
   */
  const getSupplyTemp = (): number => {
    if (isParallelBuf && bufferTemps.length > 0)  return bufferTemps[bufferTemps.length - 1];
    if (genData) {
      // Ein Kreislauf: Erzeuger hebt die Temperatur des ihm zugeführten Wassers
      // (Austritt der Rücklaufkette, z. B. Pufferkopf) um ΔT = P / (ṁ · cp) an.
      const Q_m3s = Math.max(1e-6, loopFlowM3h / 3600);
      return T_gen_inlet + generatorPowerW / (Q_m3s * RHO_CP_WATER);
    }
    return fixedSupplyTemp;
  };

  // ── Pipe water thermal capacity per radiator (initial solve) ─────────────
  const pipeCapPerRad = new Map<string, number>();
  {
    const initTemps = new Map<string, number>(
      radiatorNodes.map(n => [n.id, (n.data as RadiatorData).roomStartTemp])
    );
    const initResult = solveHydraulics(nodes, edges, initTemps, {
      supplyTemp: getSupplyTemp(), generatorFlow: primaryFlowM3h,
    });
    for (const rf of initResult.radiatorFlows) {
      pipeCapPerRad.set(rf.nodeId, rf.upstreamPipeCapWh);
    }
  }

  // ── Thermostat state ──────────────────────────────────────────────────────
  const roomTemps = new Map<string, number>(
    radiatorNodes.map(n => [n.id, (n.data as RadiatorData).roomStartTemp])
  );
  const sensedTemp = new Map<string, number>(
    radiatorNodes.map(n => [n.id, (n.data as RadiatorData).roomStartTemp])
  );

  // ── Fußbodenheizung: Estrichtemperatur (Speicher) ─────────────────────────
  //     (auch die Rücklauf-Fußbodenheizung eines Heizkörpers)
  const floorNodes = radiatorNodes.filter(n => floorPartOf(n.data as RadiatorData) !== undefined);
  const screedTemps = new Map<string, number>(floorNodes.map(n => {
    const d = n.data as RadiatorData;
    const f = floorPartOf(d)!;
    return [n.id, f.screedStartTemp ?? d.roomStartTemp];
  }));
  const screedInit = new Map(screedTemps);
  const screedCap = new Map<string, number>(
    floorNodes.map(n => [n.id, floorParams(floorPartOf(n.data as RadiatorData)!).screedCapWh])
  );

  // ── Rücklauftemperaturbegrenzer: Stellung (startet offen, System kalt) ────
  const rtbNodes = radiatorNodes.filter(n => !(n.data as RadiatorData).disabled && rtbOf(n.data as RadiatorData));
  const rtbPositions = new Map<string, number>(rtbNodes.map(n => [n.id, 1]));

  // ── Raumthermostat mit Stellantrieb (auf/zu) ──────────────────────────────
  const switchedNodes = radiatorNodes.filter(n => valveControlOf(n.data as RadiatorData) === 'on-off');
  const callForHeat = new Map<string, boolean>(switchedNodes.map(n => {
    const d = n.data as RadiatorData;
    return [n.id, d.roomStartTemp < d.targetTemp];
  }));
  // Stellantrieb startet in der Endlage, die der Anforderung entspricht
  const actuatorPos = new Map<string, number>(
    switchedNodes.map(n => [n.id, callForHeat.get(n.id) ? 1 : 0])
  );

  // ── Mischerkreise: Stellung (Primäranteil) aus dem statischen Abgleich ────
  const mixerNodes = nodes.filter(n => n.type === 'mixer');
  const mixerStates = new Map<string, MixerState>();
  if (mixerNodes.length > 0) {
    const init = solveHydraulics(nodes, edges, new Map(roomTemps), {
      supplyTemp: getSupplyTemp(), generatorFlow: primaryFlowM3h,
    });
    for (const m of init.mixers ?? []) {
      mixerStates.set(m.nodeId, { valvePos: m.valvePos, returnTemp: m.returnTemp });
    }
  }

  const dt = globalParams.timeStep;
  const stepsToRun = Math.min(Math.ceil(globalParams.simDuration / dt), MAX_STEPS);
  const truncated = Math.ceil(globalParams.simDuration / dt) > MAX_STEPS;
  const result: SimulationResult = [];

  // ── Energy balance accumulators ───────────────────────────────────────────
  const RHO_CP_J = 975 * 4180; // J/(m³·K)
  const bufVolumeM3 = bufVolume / 1000;
  const T_room_init = new Map<string, number>(
    radiatorNodes.map(n => [n.id, (n.data as RadiatorData).roomStartTemp])
  );
  let accGeneratorWh = 0, accRadiatorWh = 0, accExternalWh = 0, accEnvelopeWh = 0;
  let accBufferLossWh = 0, accDefrostWh = 0;

  for (let step = 0; step <= stepsToRun; step++) {
    const timeSec  = step * dt;
    // Zuletzt gefahrene Erzeugerleistung: Bezugspunkt für die Schrittbegrenzung
    // des Reglers. Wird vor den Vorgaben dieses Schritts (Abtauen, Sperrzeit,
    // Mindestdurchsatz) gesichert, damit die Begrenzung an der tatsächlich
    // gefahrenen Leistung ansetzt und nicht an einer Überschreibung.
    const prevGeneratorPowerW = generatorPowerW;

    // Abtauvorgang (Pause → Entzug → Pause): zeitgesteuerte Vorgabe, gilt daher
    // sofort in diesem Schritt – Vorlauf, Snapshot und Bilanz passen zusammen.
    // Der Regler-Integrator wird dabei auf 0 gehalten, damit er nach dem Abtauen
    // wieder bei null startet (kein Windup über die Störung hinweg).
    const defrost = getDefrostState(genData?.defrostEvents, timeSec);
    if (genData && defrost.active) {
      generatorPowerW = defrost.powerW;
      generatorOn = false;
      generatorIntegral = 0;
    }

    const supplyTemp = getSupplyTemp();

    // 1. Sensor low-pass filter (TRV wax element thermal lag)
    const tau = globalParams.valveActuatorTime;
    for (const n of radiatorNodes) {
      const actual = roomTemps.get(n.id) ?? (n.data as RadiatorData).roomStartTemp;
      sensedTemp.set(n.id,
        tau > 0
          ? Math.exp(-dt / tau) * sensedTemp.get(n.id)! + (1 - Math.exp(-dt / tau)) * actual
          : actual
      );
    }

    // 1b. Raumthermostat (auf/zu) mit Schaltdifferenz; der thermische
    //     Stellantrieb fährt mit seiner Laufzeit linear auf bzw. zu.
    for (const n of switchedNodes) {
      const d = n.data as RadiatorData;
      const T = roomTemps.get(n.id) ?? d.roomStartTemp;
      const h = Math.max(0, d.thermostatHysteresisK ?? DEFAULT_THERMOSTAT_HYSTERESIS_K) / 2;
      let call = callForHeat.get(n.id)!;
      if (call && T >= d.targetTemp + h) call = false;
      else if (!call && T <= d.targetTemp - h) call = true;
      callForHeat.set(n.id, call);
      const runTime = Math.max(0, d.actuatorRunTime ?? DEFAULT_ACTUATOR_RUN_TIME_S);
      const goal = call ? 1 : 0;
      const pos = actuatorPos.get(n.id)!;
      const maxStep = runTime > 0 ? dt / runTime : 1;
      actuatorPos.set(n.id, pos + Math.max(-maxStep, Math.min(maxStep, goal - pos)));
    }

    // 2. Valve positions: thermostat for radiators, flow-based for bypass valves
    //    Mit Ventileinsatz stammt der Öffnungsgrad aus der Einsatzkennlinie
    //    (Regelabweichung am gefilterten Sensor), sonst aus dem Proportionalbereich.
    //    Stellantriebe (auf/zu) liefern ihre Stellung direkt.
    const valvePositions = new Map<string, number>(
      radiatorNodes.map(n => [n.id, radiatorValveOpening(n.data as RadiatorData, sensedTemp.get(n.id)!, actuatorPos.get(n.id))])
    );
    for (const bn of bypassNodes) {
      const d = bn.data as FlowBypassData;
      // Use heating-circuit flow only (excludes bypass own contribution) to prevent oscillation
      const deviation = Math.max(0, d.minFlow - lastHeatingFlowM3h);
      const pos = Math.min(1, deviation / Math.max(0.001, d.proportionalBand));
      valvePositions.set(bn.id, pos);
    }

    // 3. Hydraulic solve
    const hydraulics = solveHydraulics(nodes, edges, roomTemps, {
      supplyTemp, valvePositions, thermostatTemps: sensedTemp,
      generatorFlow: primaryFlowM3h,
      generatorPumpBoostPercent: defrost.pumpBoostPercent,
      screedTemps, mixerStates,
      rtbPositions: rtbNodes.length > 0 ? rtbPositions : undefined,
    });
    if (hydraulics.error && step === 0) return { result: [], truncated: false, error: hydraulics.error };

    // Tatsächlicher Kreislaufvolumenstrom (Basis für den Temperaturhub des Erzeugers)
    if (hydraulics.totalFlowM3h > 0) loopFlowM3h = hydraulics.totalFlowM3h;

    // 3b. Mindestvolumenstrom (Brenner-/Verdichterschutz): unterhalb der Schwelle
    // kann der Erzeuger keine Leistung abgeben. Sonst liefe der Temperaturhub
    // ΔT = P/(ṁ·cp) bei ṁ→0 gegen unendlich (z. B. wenn alle Thermostate zu sind).
    // Die Prüfung sitzt direkt hinter der Hydraulik, damit Snapshot, Puffer und
    // Energiebilanz denselben Zustand sehen.
    if (genData) {
      const minFlowM3h = typeof genData.minFlowM3h === 'number' ? genData.minFlowM3h : 0;
      if (minFlowM3h > 0) {
        const genFlowNow = decoupledPrimary
          ? (hydraulics.primaryFlowM3h ?? primaryFlowM3h)
          : hydraulics.totalFlowM3h;
        if (genFlowNow < minFlowM3h) {
          generatorPowerW = 0;
          generatorOn = false;
        }
      }
    }

    // 4. Thermal state for each radiator
    const radData = radiatorNodes.map(n => {
      const d = n.data as RadiatorData;
      const roomTemp = roomTemps.get(n.id) ?? d.roomStartTemp;
      const radFlow = hydraulics.radiatorFlows.find(r => r.nodeId === n.id);
      const flowM3h = radFlow?.flowM3h ?? 0;
      const T_VL_here = radFlow?.supplyTemp ?? supplyTemp;
      const heat = computeEmitterHeat(d, flowM3h, T_VL_here, roomTemp, screedTemps.get(n.id));
      return {
        nodeId: n.id, label: d.label, roomTemp, heatW: heat.heatW, flowM3h,
        valvePos: valvePositions.get(n.id) ?? 0,
        returnTemp: heat.returnTemp,
        availablePressurePa: radFlow?.availablePressurePa ?? 0,
        roomHeatW: heat.roomHeatW,
        supplyTemp: T_VL_here,
        screedTemp: heat.screedTemp,
        surfaceTemp: heat.surfaceTemp,
        callForHeat: callForHeat.get(n.id),
        circuitId: radFlow?.circuitId,
        radiatorReturnTemp: heat.radiatorReturnTemp,
        radiatorHeatW: heat.radiatorHeatW,
        rtbPos: rtbPositions.get(n.id),
      };
    });

    // 4b. RTB: Die Rücklauftemperatur reagiert im Modell ohne Laufzeit auf die
    //     Stellung – eine explizite Rückkopplung (Stellung aus dem letzten
    //     Rücklauf) schwingt dann von Schritt zu Schritt. Stattdessen wird lokal
    //     die Gleichgewichtsstellung bestimmt (Stellung passt zur Rücklauftemperatur,
    //     die sie bei gleichem Differenzdruck am Zweig erzeugt); die tatsächliche
    //     Stellung folgt ihr mit der Trägheit des Dehnstoff-Fühlers.
    //     Ohne Durchfluss (Heizkörperventil zu) kühlt das Wasser am Fühler auf
    //     Estrichtemperatur ab: Ziel ist dann die Öffnung bei dieser Temperatur.
    for (const n of rtbNodes) {
      const d = n.data as RadiatorData;
      const rtb = rtbOf(d)!;
      const entry = radData.find(r => r.nodeId === n.id)!;
      const p0 = rtbPositions.get(n.id)!;
      let goal: number;
      const Q0 = entry.flowM3h / 3600;
      if (Q0 > 1e-9 && entry.availablePressurePa > 0) {
        const dp = entry.availablePressurePa;
        // Widerstand vor dem RTB (Ventil, Rohre) aus dem aktuellen Betriebspunkt
        const R_rest = Math.max(0, dp / (Q0 * Q0) - emitterSeriesR(d, p0));
        const roomT = roomTemps.get(n.id) ?? d.roomStartTemp;
        goal = solveRtbPosition(rtb, p => {
          const R = R_rest + emitterSeriesR(d, p);
          const flow = R > 0 ? Math.sqrt(dp / R) * 3600 : 0;
          return computeEmitterHeat(d, flow, entry.supplyTemp, roomT, screedTemps.get(n.id)).returnTemp;
        });
      } else {
        goal = rtbOpening(rtb, entry.screedTemp ?? entry.roomTemp);
      }
      const tau = Math.max(0, rtb.sensorTimeS);
      const a = tau > 0 ? 1 - Math.exp(-dt / tau) : 1;
      rtbPositions.set(n.id, p0 + a * (goal - p0));
    }

    // Gemischte Rücklauftemperatur des Heizkreises (vor der Puffer-/Kettenrechnung).
    // Mit Mischern zählt nur der Hauptkreis: Verbraucher dort + Primärrücklauf der Mischer.
    const T_circ_return = hydraulics.mixers
      ? primaryReturnTemp(hydraulics.radiatorFlows, radData, nodes, bufferTemps[0] ?? bufInitTemp)
      : avgReturnTemp(radData, bufferTemps[0] ?? bufInitTemp);

    // 5. Generator and buffer snapshot for data point
    let bufferSnap: SimDataPoint['buffer'];
    if (hasBuffer || genData) {
      // Erzeuger-Vor- und -Rücklauftemperatur (Primärseite). Bei Pufferbetrieb saugt
      // der Erzeuger den Pufferboden an – der Heizkreisrücklauf wird im Puffer
      // hochgemischt, der Erzeuger-Rücklauf ist also wärmer als der Heizkreisrücklauf.
      const generatorOnBuffer = decoupledPrimary;
      const generatorReturnTemp = generatorOnBuffer
        ? (bufferTemps[0] ?? bufInitTemp)
        : T_gen_inlet;
      const generatorLiftFlowM3h = generatorOnBuffer ? primaryFlowM3h : loopFlowM3h;
      const generatorSupplyTemp = generatorReturnTemp
        + generatorPowerW / (Math.max(1e-6, generatorLiftFlowM3h / 3600) * RHO_CP_WATER);
      // Always use getGeneratorSensorTemp: correctly falls back to supplyTemp when no buffer
      const sensorTemp = genData
        ? getGeneratorSensorTemp(bufferTemps, genData.sensor, hydraulics.nodeReturnTemps, supplyTemp)
        : supplyTemp;
      const lockoutNow = genData ? isLockoutActive(genData.lockoutPeriods, timeSec) : false;
      const maxPow = genData?.maxPower ?? 0;
      bufferSnap = {
        layerTemps: [...bufferTemps],
        topTemp: bufferTemps[bufferTemps.length - 1] ?? bufInitTemp,
        bottomTemp: bufferTemps[0] ?? bufInitTemp,
        generatorPowerW,
        generatorPowerPercent: maxPow > 0 ? (generatorPowerW / maxPow) * 100 : 0,
        primaryFlowM3h,
        generatorFlowM3h: decoupledPrimary ? primaryFlowM3h : hydraulics.totalFlowM3h,
        generatorReturnTemp,
        generatorSupplyTemp,
        generatorOn,
        sensorTemp,
        lockoutActive: lockoutNow,
        defrostActive: defrost.active,
        defrostPhase: defrost.phase ?? undefined,
      };
    }

    result.push({
      time: timeSec,
      radiators: radData,
      mixers: hydraulics.mixers?.map(m => ({
        nodeId: m.nodeId,
        label: (nodes.find(n => n.id === m.nodeId)?.data as MixerData | undefined)?.label ?? m.nodeId,
        supplyTemp: m.supplyTemp,
        targetTemp: m.targetTemp,
        returnTemp: m.returnTemp,
        primarySupplyTemp: m.primarySupplyTemp,
        primaryFlowM3h: m.primaryFlowM3h,
        secondaryFlowM3h: m.secondaryFlowM3h,
        valvePos: m.valvePos,
        heatW: m.heatW,
        pumpPressurePa: m.pumpPressurePa,
      })),
      bypasses: bypassNodes.map(bn => {
        const bf = hydraulics.radiatorFlows.find(r => r.nodeId === bn.id);
        return {
          nodeId: bn.id,
          label: (bn.data as FlowBypassData).label,
          flowM3h: bf?.flowM3h ?? 0,
          valvePos: valvePositions.get(bn.id) ?? 0,
        };
      }),
      totalFlowM3h: hydraulics.totalFlowM3h,
      supplyTemp,
      returnTemp: T_circ_return,
      hydraulic: {
        edgeFlows: Object.fromEntries(hydraulics.edgeFlows),
        edgePressureDrops: Object.fromEntries(hydraulics.edgePressureDrops),
        nodePressures: Object.fromEntries(hydraulics.nodePressures),
        nodeReturnTemps: Object.fromEntries(hydraulics.nodeReturnTemps),
        pumpPressurePa: hydraulics.pumpPressurePa,
      },
      buffer: bufferSnap,
      vlrlTemps: {
        vlTemp: bufferTemps[bufferTemps.length - 1] ?? bufInitTemp,
        rlTemp: bufferTemps[0] ?? bufInitTemp,
      },
    });
    if (step === stepsToRun) break;

    // 6. Room temperature update (Euler forward)
    {
      const dt_h = dt / 3600;
      // Je Raum: Wärme aller Heizflächen, Verlust, Kapazität und Fremdwärme
      // einmal; alle Heizflächen des Raums sehen dieselbe Raumtemperatur.
      for (const room of roomIndex.rooms) {
        const d = room.lead;
        const roomTemp = roomTemps.get(room.leadId)!;
        let roomHeatW = 0;
        let pipeCap = 0;
        for (const id of room.memberIds) {
          const entry = radData.find(r => r.nodeId === id)!;
          roomHeatW += entry.roomHeatW;
          pipeCap += pipeCapPerRad.get(id) ?? 0;
          // Fußbodenheizung: Estrich nimmt die Differenz Wasser- minus Raumleistung auf
          const T_s = screedTemps.get(id);
          if (T_s !== undefined) {
            const C_s = screedCap.get(id) ?? 1;
            screedTemps.set(id, T_s + dt * (entry.heatW - entry.roomHeatW) / (C_s * 3600));
          }
          accRadiatorWh += entry.heatW * dt_h;
        }
        const C_eff = d.roomHeatCapacity + pipeCap;
        const externalHeatW = getTotalExternalHeatPower(d, globalParams, timeSec);
        const envelopeW = d.roomHeatLoss * (roomTemp - globalParams.outsideTemp);
        const next = roomTemp + dt * (roomHeatW + externalHeatW - envelopeW) / (C_eff * 3600);
        for (const id of room.memberIds) roomTemps.set(id, next);
        // Energy balance accumulation
        accExternalWh += externalHeatW * dt_h;
        accEnvelopeWh += envelopeW * dt_h;
      }
    }

    // 6b. Mischer: Stellmotor fährt mit seiner Laufzeit auf die Stellung, die
    //     den Sollwert liefert (Primäranteil aus Vorlauf und Sekundärrücklauf).
    for (const m of hydraulics.mixers ?? []) {
      const md = nodes.find(n => n.id === m.nodeId)?.data as MixerData | undefined;
      const st = mixerStates.get(m.nodeId) ?? { valvePos: m.valvePos };
      const ideal = idealMixerFraction(m.primarySupplyTemp, m.targetTemp, m.returnTemp);
      const runTime = Math.max(0, md?.actuatorTime ?? 0);
      const maxStep = runTime > 0 ? dt / runTime : 1;
      const pos = st.valvePos + Math.max(-maxStep, Math.min(maxStep, ideal - st.valvePos));
      mixerStates.set(m.nodeId, { valvePos: pos, returnTemp: m.returnTemp });
    }

    // 7. Generator control (new heat-generator node)
    if (genData) {
      // Always use getGeneratorSensorTemp: for buffer-layer+no buffer it returns supplyTemp,
      // which is the physically correct control variable for a boiler/heat pump without buffer.
      const sensorTemp = getGeneratorSensorTemp(bufferTemps, genData.sensor, hydraulics.nodeReturnTemps, supplyTemp);
      const lockoutNow = isLockoutActive(genData.lockoutPeriods, timeSec);

      // Abtauvorgang hat Vorrang vor Sperrzeiten und Regelung: in den Pausen ist
      // die Leistung 0 (Pumpe läuft weiter), beim Entzug ist sie negativ – das
      // Umlaufwasser wird gekühlt, der Vorlauf ist kälter als der Rücklauf.
      if (defrost.active) {
        generatorPowerW = defrost.powerW;
        generatorOn = false;
      } else if (lockoutNow) {
        generatorPowerW = 0;
        generatorOn = false;
      } else if (genData.mode === 'constant') {
        generatorPowerW = genData.maxPower;
        generatorOn = true;
      } else if (genData.mode === 'on-off') {
        if (generatorOn && sensorTemp >= genData.offTemp) {
          generatorPowerW = 0; generatorOn = false;
        } else if (!generatorOn && sensorTemp <= genData.onTemp) {
          generatorPowerW = genData.maxPower; generatorOn = true;
        }
      } else {
        // variable: reiner I-Regler (mit einstellbarer Schrittbegrenzung)
        const piResult = computeVariablePower(
          sensorTemp, genData.targetTemp,
          (genData.integralTime as number) ?? 120,
          genData.maxPower, genData.minPower,
          generatorIntegral, dt,
          {
            // Änderung je Schritt deckeln: unabhängig vom Regelfehler höchstens
            // X % der Maximalleistung je 60 s (0 = Begrenzung aus).
            prevPower: prevGeneratorPowerW,
            maxStepPercentPerMin:
              (genData.maxPowerStepPercentPerMin as number) ?? DEFAULT_MAX_POWER_STEP_PERCENT_PER_MIN,
          }
        );
        generatorPowerW   = piResult.power;
        generatorIntegral = piResult.newIntegral;
        generatorOn = generatorPowerW > 0;
      }

      // Mindestvolumenstrom-Grenze wird in Schritt 3b geprüft (dort liegt der
      // aktuelle Durchfluss vor) – hier nur der Primär-/Erzeugervolumenstrom für
      // den nächsten Schritt.
      // Druck-/Kennlinienmodi des entkoppelten Primärkreises löst der Solver
      // (Rohrnetz + Pumpenkennlinie); Volumenstrom-Vorgaben kommen aus den Parametern.
      const pressureMode = genData.pumpMode === 'constant-pressure'
        || genData.pumpMode === 'proportional-pressure';
      primaryFlowM3h = (decoupledPrimary && pressureMode && hydraulics.primaryFlowM3h != null)
        ? hydraulics.primaryFlowM3h
        : computePrimaryFlow(
            genData.pumpMode, generatorPowerW, genData.maxPower, genData.minPower,
            genData.pumpMinFlow, genData.pumpMaxFlow, genData.pumpConstantFlow,
            hydraulics.totalFlowM3h
          );
    }

    // 8. Buffer thermal update
    let chainRan = false;
    if (newBufData && bufferTemps.length > 0) {
      if (isParallelBuf && genData) {
        // Generator charges from buffer bottom → buffer top (decoupled circuits)
        const Q_sec  = hydraulics.totalFlowM3h / 3600;
        const Q_prim = primaryFlowM3h / 3600;
        const T_prim_in = generatorOutletTemp(bufferTemps[0], Q_prim, generatorPowerW);
        stepBuffer(bufferTemps, Q_prim, Q_sec, T_prim_in, T_circ_return, dt, bufCfg);
      } else if (isSeriesBuf && seriesBufInReturn) {
        // 2-Anschluss-Puffer liegt im Rücklauf: der gesamte Kreisvolumenstrom
        // durchströmt ihn von unten nach oben. Die Geräte der Kette werden in
        // Strömungsrichtung durchlaufen; der Austritt speist den Erzeuger.
        chainRan = true;
        let T = T_circ_return;
        for (const step of rlChain) {
          const node = nodes.find(n => n.id === step.nodeId);
          if (node?.type === 'buffer') {
            T = stepBufferSeries(bufferTemps, hydraulics.totalFlowM3h / 3600, T, dt, bufCfg);
          }
          // Pumpen sind thermisch neutral (Verlustleistung wird vernachlässigt).
        }
        T_gen_inlet = T;
      }
      // Fall "Reihenpuffer im Vorlauf gezeichnet": bewusst keine thermische
      // Wirkung – die Topologie-Warnung weist auf die Fehlverdrahtung hin.
    }

    // 9. Energy balance accumulation for generator and buffer
    {
      const dt_h = dt / 3600;
      accGeneratorWh += generatorPowerW * dt_h;
      // Wärmeentzug beim Abtauen verlässt das System (z. B. Abtauen des Verdampfers).
      if (defrost.phase === 'extract') accDefrostWh += Math.max(0, -generatorPowerW) * dt_h;
      if (bufferTemps.length > 0) {
        const T_avg = bufferTemps.reduce((s, T) => s + T, 0) / bufferTemps.length;
        accBufferLossWh += bufHeatLoss * Math.max(0, T_avg - (globalParams.outsideTemp + 20)) * dt_h;
      }
    }

    // 10. Update generator inlet temperature for next step
    if (!chainRan && !hasBuffer && genData) {
      // Ein Kreislauf ohne Puffer: der Erzeuger saugt den Heizkreisrücklauf an
      T_gen_inlet = T_circ_return;
    }

    // Update heating-only flow for bypass control (radiator flows only, no bypass contribution)
    // Nur der Hauptkreis zählt: Verbraucher hinter Mischern laufen über die Mischerpumpe.
    lastHeatingFlowM3h = hydraulics.radiatorFlows
      .filter(f => !f.circuitId && !bypassNodes.some(bn => bn.id === f.nodeId))
      .reduce((sum, f) => sum + f.flowM3h, 0);
  }

  // ── Final energy balance ──────────────────────────────────────────────────
  let balance: EnergyBalance | undefined;
  {
    // Buffer storage change
    let bufferStorageWh = 0;
    if (bufferTemps.length > 0 && bufVolumeM3 > 0) {
      const V_layer = bufVolumeM3 / bufferTemps.length;
      const E_final = bufferTemps.reduce((s, T) => s + T * V_layer * RHO_CP_J, 0);
      const E_init  = bufInitTemp * bufVolumeM3 * RHO_CP_J;
      bufferStorageWh = (E_final - E_init) / 3600;
    }

    // Room + pipe storage change
    let roomStorageWh = 0;
    let pipeStorageWh = 0;
    for (const n of radiatorNodes) {
      const d = n.data as RadiatorData;
      const dT = (roomTemps.get(n.id) ?? d.roomStartTemp) - (T_room_init.get(n.id) ?? d.roomStartTemp);
      // Raumkapazität einmal je Raum (bei der ersten Heizfläche)
      if (roomIndex.roomOf.get(n.id)?.leadId === n.id) roomStorageWh += d.roomHeatCapacity * dT;
      pipeStorageWh += (pipeCapPerRad.get(n.id) ?? 0) * dT;
    }

    // Estrich der Fußbodenheizungen: Speicher zwischen Heizwasser und Raum
    let screedStorageWh = 0;
    for (const [id, T] of screedTemps) {
      screedStorageWh += (screedCap.get(id) ?? 0) * (T - (screedInit.get(id) ?? T));
    }

    const waterSideResidual = accGeneratorWh - accRadiatorWh - accBufferLossWh - bufferStorageWh;
    // Pipe water is thermally lumped with the room (C_eff), so it belongs to the room side.
    // radiatorHeatWh ist die wasserseitige Abgabe; was davon im Estrich bleibt,
    // ist noch nicht im Raum angekommen.
    const roomSideResidual = accRadiatorWh + accExternalWh - accEnvelopeWh - roomStorageWh - pipeStorageWh
      - screedStorageWh;

    balance = {
      generatorHeatWh: accGeneratorWh,
      radiatorHeatWh: accRadiatorWh,
      bufferLossWh: accBufferLossWh,
      bufferStorageWh,
      pipeStorageWh,
      screedStorageWh,
      waterSideResidualWh: waterSideResidual,
      defrostExtractWh: accDefrostWh,
      externalHeatWh: accExternalWh,
      envelopeLossWh: accEnvelopeWh,
      roomStorageWh,
      roomSideResidualWh: roomSideResidual,
    };
  }

  return { result, truncated, balance };
}
