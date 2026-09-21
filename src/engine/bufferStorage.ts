/**
 * 1-D stratified buffer storage model.
 *
 * Layers: index 0 = bottom (cold), index N-1 = top (hot).
 * Primary circuit: enters at top (T_prim_in from generator), exits at bottom.
 * Secondary circuit: exits at top (to heating network), enters at bottom (return).
 *
 * Advection uses first-order upwind differencing; turbulent mixing is modelled as
 * effective diffusivity scaled by the total volumetric flow rate.
 */
import type { GeneratorSensor, LockoutPeriod, HeatGeneratorData, DefrostEvent } from '../types';

const RHO = 975;   // kg/m³
const CP = 4180;   // J/(kg·K)
const LAMBDA_W = 0.65; // W/(m·K) — molecular thermal conductivity of water

export interface BufferConfig {
  volume: number;         // m³
  nLayers: number;
  diameter: number;       // m (cross-section for mixing calculation)
  heatLossUA: number;     // W/K total ambient losses (distributed uniformly)
  ambientTemp: number;    // °C
  turbulenceFactor: number; // α_turb ≈ 0.01–0.05
}

/**
 * Advance buffer layer temperatures by one timestep dt.
 * The array T is mutated in-place.
 * Returns the effective generator power actually delivered this step [W].
 */
export function stepBuffer(
  T: number[],
  Q_prim: number,   // m³/s primary flow (generator → buffer)
  Q_sec: number,    // m³/s secondary flow (buffer → heating network)
  T_prim_in: number, // °C  generator outlet (enters buffer top)
  T_sec_in: number,  // °C  heating-network return (enters buffer bottom)
  dt: number,
  cfg: BufferConfig
): void {
  const N = T.length;
  const V_layer = cfg.volume / N;            // m³ per layer
  const A = Math.PI * (cfg.diameter / 2) ** 2; // m²
  const dz = cfg.volume / (A * N);           // layer height [m]

  // Effective diffusivity (Bahnfleth-Musser turbulence model)
  const lam_eff = LAMBDA_W + cfg.turbulenceFactor * RHO * CP * (Q_prim + Q_sec) / A;
  const D_eff = lam_eff / (RHO * CP);        // m²/s

  // CFL-based adaptive sub-stepping for numerical stability
  const Q_net = Q_prim - Q_sec; // positive → net downward (charging dominant)
  const dt_adv = Q_net !== 0 ? (V_layer / Math.abs(Q_net)) : Infinity;
  const dt_dif = dz * dz / (2 * D_eff + 1e-15);
  const n_sub = Math.max(1, Math.ceil(dt / Math.min(dt_adv, dt_dif)));
  const dt_s = dt / n_sub;

  const dT = new Float64Array(N);

  for (let sub = 0; sub < n_sub; sub++) {
    // ── Advection (upwind) ─────────────────────────────────────────────────
    // Top layer
    dT[N - 1] = (
      Q_prim * (T_prim_in - T[N - 1])
      + Math.max(-Q_net, 0) * (T[N - 2] - T[N - 1])
    ) / V_layer * dt_s;

    // Bottom layer
    dT[0] = (
      Q_sec * (T_sec_in - T[0])
      + Math.max(Q_net, 0) * (T[1] - T[0])
    ) / V_layer * dt_s;

    // Middle layers
    for (let i = 1; i < N - 1; i++) {
      dT[i] = (
        Math.max(Q_net, 0) * (T[i + 1] - T[i])
        + Math.max(-Q_net, 0) * (T[i - 1] - T[i])
      ) / V_layer * dt_s;
    }

    // ── Diffusion / turbulent mixing ───────────────────────────────────────
    for (let i = 0; i < N; i++) {
      const T_up = i < N - 1 ? T[i + 1] : T[i];
      const T_dn = i > 0 ? T[i - 1] : T[i];
      dT[i] += D_eff * (T_up - 2 * T[i] + T_dn) / (dz * dz) * dt_s;
    }

    // ── Ambient heat loss ─────────────────────────────────────────────────
    const UA_layer = cfg.heatLossUA / N;
    for (let i = 0; i < N; i++) {
      dT[i] -= UA_layer * (T[i] - cfg.ambientTemp) / (V_layer * RHO * CP) * dt_s;
    }

    // Apply
    for (let i = 0; i < N; i++) T[i] += dT[i];

    // ── Buoyancy correction: remove temperature inversions ─────────────────
    for (let i = 0; i < N - 1; i++) {
      if (T[i] > T[i + 1] + 0.01) {
        const m = (T[i] + T[i + 1]) / 2;
        T[i] = m;
        T[i + 1] = m;
      }
    }
  }
}

/** Compute generator outlet temperature given current buffer bottom temp [°C]. */
export function generatorOutletTemp(
  T_buffer_bottom: number,
  Q_prim_m3s: number,
  generatorPowerW: number
): number {
  if (Q_prim_m3s < 1e-9) return T_buffer_bottom;
  return T_buffer_bottom + generatorPowerW / (Q_prim_m3s * RHO * CP);
}

/** Decide generator power for on-off mode. */
export function generatorOnOffPower(
  T_buffer_top: number,
  currentlyOn: boolean,
  data: { generatorPower: number; generatorOnTemp: number; generatorOffTemp: number }
): { power: number; on: boolean } {
  if (currentlyOn && T_buffer_top >= data.generatorOffTemp) {
    return { power: 0, on: false };
  }
  if (!currentlyOn && T_buffer_top <= data.generatorOnTemp) {
    return { power: data.generatorPower, on: true };
  }
  return { power: currentlyOn ? data.generatorPower : 0, on: currentlyOn };
}

// ── Phase 13: Heat generator control helpers ─────────────────────────────────

/** Read current temperature at the configured sensor. */
export function getGeneratorSensorTemp(
  bufferTemps: number[],
  sensor: GeneratorSensor,
  nodeReturnTemps: Map<string, number>,
  supplyTemp: number
): number {
  if (sensor.type === 'buffer-layer') {
    const idx = Math.max(0, Math.min(bufferTemps.length - 1, sensor.layerIndex));
    return bufferTemps[idx] ?? bufferTemps[bufferTemps.length - 1] ?? 20;
  }
  if (sensor.type === 'node-supply') {
    // In the simplified model all supply nodes share the same forward temperature.
    return supplyTemp;
  }
  // type === 'node': return temperature at that node
  return nodeReturnTemps.get(sensor.nodeId) ?? bufferTemps[bufferTemps.length - 1] ?? supplyTemp;
}

/**
 * Schrittbegrenzung des I-Reglers in % von `maxPower` je 60 s, wenn das Feld in
 * der Projektdatei fehlt (ältere Dateien). 0 = Begrenzung aus.
 */
export const DEFAULT_MAX_POWER_STEP_PERCENT_PER_MIN = 30;

/** Ergebnis der Schrittbegrenzung – getrennt berechenbar (auch für die UI). */
export function maxPowerStepW(maxPower: number, percentPerMin: number, dt: number): number {
  return Math.max(0, maxPower) * (Math.max(0, percentPerMin) / 100) * (dt / 60);
}

/**
 * Reiner I-Regler für die variable Erzeugerleistung (der P-Anteil entfällt).
 *
 * Die Leistung folgt ausschließlich dem aufintegrierten Regelfehler. Auslegung
 * über die Integralzeit: `integralTime` ist diejenige Zeit, in der die Leistung
 * bei 1 K Regelabweichung von 0 auf die Maximalleistung läuft
 * (Ki = maxPower / integralTime [W je K·s]).
 *
 * `options.maxStepPercentPerMin` begrenzt zusätzlich die **Änderung** der
 * Stellgröße: unabhängig davon, wie groß der Regelfehler ist, darf sich die
 * Leistung höchstens um diesen Anteil von `maxPower` je 60 s ändern
 * (Slew Rate, z. B. Verdichterschutz). Bezugspunkt ist die zuletzt gefahrene
 * Leistung `options.prevPower`, begrenzt auf den Stellbereich
 * [minPower, maxPower] – dadurch rampt der Erzeuger nach einer Vorgabe
 * (Abtauen, Sperrzeit, Mindestdurchsatz) aus dem erlaubten Bereich heraus,
 * statt aus einem kurzzeitig negativen Wert.
 *
 * Anti-Windup: der Integrator friert ein, wenn die Stellgröße in Richtung des
 * Regelfehlers festgehalten wird – an der Leistungsgrenze **oder** durch die
 * Schrittbegrenzung. Sonst liefe der Integrator über und die Leistung würde
 * überschwingen, sobald die Begrenzung freigegeben ist.
 *
 * @param integral aufintegrierter Regelfehler [K·s]
 * @param options.prevPower zuletzt gefahrene Leistung [W]
 * @param options.maxStepPercentPerMin Schrittbegrenzung [% von maxPower je 60 s], 0 = aus
 */
export function computeVariablePower(
  sensorTemp: number,
  targetTemp: number,
  integralTime: number,
  maxPower: number,
  minPower: number,
  integral: number,
  dt: number,
  options: { prevPower?: number; maxStepPercentPerMin?: number } = {}
): { power: number; newIntegral: number } {
  const { prevPower, maxStepPercentPerMin = 0 } = options;
  const Ti = Math.max(1, integralTime);
  const Ki = maxPower / Ti; // W je (K·s)
  const error = targetTemp - sensorTemp;

  // Wunschleistung aus dem Integrator, begrenzt auf den Stellbereich
  const demand = Math.max(minPower, Math.min(maxPower, Ki * integral));

  // Schrittbegrenzung: Änderung je Zeitschritt deckeln
  let power = demand;
  let rateLimited = false;
  if (maxStepPercentPerMin > 0 && typeof prevPower === 'number') {
    const base = Math.max(minPower, Math.min(maxPower, prevPower));
    const maxStep = maxPowerStepW(maxPower, maxStepPercentPerMin, dt);
    power = Math.max(base - maxStep, Math.min(base + maxStep, demand));
    rateLimited = power !== demand;
  }

  // Anti-Windup an der Leistungsgrenze …
  const saturatedHigh = power >= maxPower && error > 0;
  const saturatedLow  = power <= minPower && error < 0;
  // … und an der Schrittbegrenzung. Nur wenn der Fehler in dieselbe Richtung
  // drückt wie die Begrenzung, wird der Integrator eingefroren; drückt der
  // Fehler dagegen, muss der Integrator weiterlaufen (sonst käme die
  // Sollwertbildung nie wieder zurück).
  const heldUp   = rateLimited && power < demand && error > 0;
  const heldDown = rateLimited && power > demand && error < 0;
  const newIntegral = (saturatedHigh || saturatedLow || heldUp || heldDown)
    ? integral
    : integral + error * dt;

  return { power, newIntegral };
}

/** Returns true if any lockout period is active at the given simulation time. */
export function isLockoutActive(lockoutPeriods: LockoutPeriod[], timeSec: number): boolean {
  return lockoutPeriods.some(p => timeSec >= p.startTime && timeSec < p.endTime);
}

/** Phase innerhalb eines Abtauvorgangs. */
export type DefrostPhase = 'pause-before' | 'extract' | 'pause-after';

/** Leistungs- und Pumpenvorgabe des Erzeugers während eines Abtauvorgangs. */
export type DefrostState = {
  active: boolean;
  phase: DefrostPhase | null;
  /** Erzeugerleistung: 0 in den Pausen, negativ beim Entzug [W]. */
  powerW: number;
  /** Anhebung des Pumpen-Sollwerts in % (nur während des Entzugs). */
  pumpBoostPercent: number;
  eventId: string | null;
};

/** Vorgabe außerhalb eines Abtauvorgangs. */
export const NO_DEFROST: DefrostState = {
  active: false, phase: null, powerW: 0, pumpBoostPercent: 0, eventId: null,
};

/**
 * Abtauzustand zum Zeitpunkt `timeSec` bestimmen.
 *
 * Ablauf je Vorgang: Pause → Entzug (negative Leistung) → Pause; die Pausen
 * bedeuten „Pumpe läuft, Leistung = 0“. Der Pumpen-Boost gilt nur während des
 * Entzugs. Bei überlappenden Vorgängen gewinnt der erste passende.
 */
export function getDefrostState(events: DefrostEvent[] | undefined, timeSec: number): DefrostState {
  if (!events || events.length === 0) return NO_DEFROST;
  for (const e of events) {
    const t0 = e.startTime;
    const t1 = t0 + Math.max(0, e.pauseBefore ?? 0);
    const t2 = t1 + Math.max(0, e.extractDuration ?? 0);
    const t3 = t2 + Math.max(0, e.pauseAfter ?? 0);
    if (timeSec < t0 || timeSec >= t3) continue;
    const boost = Math.max(0, e.pumpBoostPercent ?? 0);
    if (timeSec < t1) {
      return { active: true, phase: 'pause-before', powerW: 0, pumpBoostPercent: 0, eventId: e.id };
    }
    if (timeSec < t2) {
      return {
        active: true, phase: 'extract',
        powerW: -Math.abs(e.extractPowerW ?? 0),
        pumpBoostPercent: boost,
        eventId: e.id,
      };
    }
    return { active: true, phase: 'pause-after', powerW: 0, pumpBoostPercent: 0, eventId: e.id };
  }
  return NO_DEFROST;
}

/** Calculate primary pump volume flow based on pump mode. */
export function computePrimaryFlow(
  pumpMode: HeatGeneratorData['pumpMode'],
  currentPower: number,
  maxPower: number,
  minPower: number,
  pumpMinFlow: number,
  pumpMaxFlow: number,
  pumpConstantFlow: number,
  secondaryFlowM3h: number
): number {
  if (pumpMode === 'constant') return pumpConstantFlow;
  // Pressure modes and follow-secondary: flow is determined by the hydraulic solve or secondary
  if (pumpMode === 'constant-pressure' || pumpMode === 'proportional-pressure' || pumpMode === 'follow-secondary') {
    return secondaryFlowM3h; // hydraulic solve result becomes the primary flow
  }
  // proportional: linear interpolation between min and max flow
  const powerRange = Math.max(1, maxPower - minPower);
  const ratio = Math.max(0, Math.min(1, (currentPower - minPower) / powerRange));
  return pumpMinFlow + ratio * (pumpMaxFlow - pumpMinFlow);
}

/**
 * Advance buffer in series-return topology (single flow path).
 * Water flows in at T_in (index 0, bottom/cold side) and out at index N-1 (top/warm side).
 * T array is mutated in-place.
 *
 * @returns Austrittstemperatur des Wassers (= Pufferkopf **vor** dem Zeitschritt) [°C]
 */
export function stepBufferSeries(
  T: number[],
  Q_m3s: number,
  T_in: number,
  dt: number,
  cfg: BufferConfig
): number {
  if (T.length === 0) return T_in;
  const outletTemp = T[T.length - 1];
  // Re-use the existing stepBuffer with equal primary and secondary flows.
  // primary enters at top (N-1), secondary enters at bottom (0).
  // For series-return the roles are reversed: cold water enters at bottom (index 0)
  // and exits warm at top (N-1). We achieve this by treating the incoming
  // return flow as "secondary" (enters at bottom) with Q_sec = Q_circuit,
  // and no primary inflow (Q_prim = 0).
  stepBuffer(T, 0, Q_m3s, outletTemp, T_in, dt, cfg);
  return outletTemp;
}
