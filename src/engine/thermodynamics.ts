// EN 442 radiator heat output with return-temperature iteration

const DT_LOG_NORM = 49.83; // K, log mean temperature difference at 75/65/20 °C
const N_EXPONENT = 1.3; // typical panel radiator exponent
const RHO = 975; // kg/m³ (water at ~65 °C)
const CP = 4180; // J/(kg·K)

function dtLog(T_VL: number, T_RL: number, T_room: number): number {
  const dt1 = T_VL - T_room;
  const dt2 = T_RL - T_room;
  if (dt1 <= 0 || dt2 <= 0) return 0;
  if (Math.abs(dt1 - dt2) < 0.001) return dt1; // avoid log(1) → 0
  return (dt1 - dt2) / Math.log(dt1 / dt2);
}

export interface HeatOutputResult {
  heatW: number;
  returnTemp: number;
}

/** Solve EN 442 heat output via damped fixed-point iteration for T_RL. */
export function computeRadiatorHeat(
  flowM3h: number,
  supplyTemp: number,
  roomTemp: number,
  nominalPower: number
): HeatOutputResult {
  const Q_m3s = flowM3h / 3600;
  const m_dot = Q_m3s * RHO; // kg/s

  if (m_dot < 1e-10 || supplyTemp <= roomTemp + 0.5) {
    return { heatW: 0, returnTemp: roomTemp };
  }

  let T_RL = Math.max(roomTemp + 0.5, supplyTemp - 15); // initial guess

  for (let i = 0; i < 30; i++) {
    const dtl = dtLog(supplyTemp, T_RL, roomTemp);
    if (dtl <= 0) return { heatW: 0, returnTemp: roomTemp };

    const Q_EN = nominalPower * Math.pow(dtl / DT_LOG_NORM, N_EXPONENT);
    const T_RL_new = supplyTemp - Q_EN / (m_dot * CP);

    // Low-flow limit: water equilibrates with room; update T_RL before breaking
    if (T_RL_new < roomTemp + 0.1) { T_RL = roomTemp + 0.1; break; }
    if (Math.abs(T_RL_new - T_RL) < 0.005) { T_RL = T_RL_new; break; }
    T_RL = 0.4 * T_RL + 0.6 * T_RL_new; // damped update
  }

  T_RL = Math.max(roomTemp + 0.1, T_RL);
  const dtl = dtLog(supplyTemp, T_RL, roomTemp);
  const heatW_EN = Math.max(0, nominalPower * Math.pow(Math.max(0, dtl) / DT_LOG_NORM, N_EXPONENT));
  // Energy balance: heat can never exceed what the flow actually carries (ṁ · cₚ · ΔT)
  const heatW = Math.min(heatW_EN, m_dot * CP * (supplyTemp - T_RL));

  return { heatW: Math.max(0, heatW), returnTemp: T_RL };
}
