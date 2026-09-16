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
