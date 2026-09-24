// EN 442 radiator heat output with return-temperature iteration

import type { ExternalHeatSource } from '../types';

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

/** Solve EN 442 heat output. Bisection on T_RL guarantees convergence at all flow rates. */
export function computeRadiatorHeat(
  flowM3h: number,
  supplyTemp: number,
  roomTemp: number,
  nominalPower: number,
  exponent: number = N_EXPONENT,
): HeatOutputResult {
  const Q_m3s = flowM3h / 3600;
  const m_dot = Q_m3s * RHO;

  if (m_dot < 1e-10 || supplyTemp <= roomTemp + 0.5) {
    return { heatW: 0, returnTemp: roomTemp };
  }

  const m_dot_cp = m_dot * CP;

  // f(T_RL) = Q_energy_balance − Q_EN442: >0 near T_room, <0 near T_VL
  const f = (T_RL: number): number => {
    const dtl = dtLog(supplyTemp, T_RL, roomTemp);
    const Q_EN = dtl > 0 ? nominalPower * Math.pow(dtl / DT_LOG_NORM, exponent) : 0;
    return m_dot_cp * (supplyTemp - T_RL) - Q_EN;
  };

  const lo0 = roomTemp + 0.01;
  const hi0 = supplyTemp - 0.001;
  if (hi0 <= lo0) return { heatW: 0, returnTemp: roomTemp };

  // Very low flow: EN 442 would require T_RL < T_room → energy-balance limit
  if (f(lo0) <= 0) {
    return { heatW: m_dot_cp * (supplyTemp - lo0), returnTemp: lo0 };
  }

  // Very high flow: Q_EB exceeds EN 442 even near T_VL → heat bounded by EN 442 max
  if (f(hi0) >= 0) {
    const heatW = nominalPower * Math.pow((supplyTemp - roomTemp) / DT_LOG_NORM, exponent);
    return {
      heatW: Math.max(0, heatW),
      returnTemp: Math.max(lo0, supplyTemp - heatW / m_dot_cp),
    };
  }

  let lo = lo0, hi = hi0;
  for (let i = 0; i < 52; i++) {
    const mid = (lo + hi) / 2;
    if (f(mid) > 0) lo = mid; else hi = mid;
    if (hi - lo < 0.005) break;
  }

  const T_RL = (lo + hi) / 2;
  const dtl = dtLog(supplyTemp, T_RL, roomTemp);
  const heatW = nominalPower * Math.pow(Math.max(0, dtl) / DT_LOG_NORM, exponent);
  return { heatW: Math.max(0, heatW), returnTemp: T_RL };
}

/**
 * Equilibrium room temperature where radiator heat output equals room heat loss.
 * Solves: computeRadiatorHeat(flow, supplyTemp, T_room).heatW = roomHeatLoss × (T_room - outsideTemp)
 */
export function computeEquilibriumRoomTemp(
  flowM3h: number,
  supplyTemp: number,
  outsideTemp: number,
  nominalPower: number,
  roomHeatLoss: number,
  exponent: number = N_EXPONENT,
): number {
  if (roomHeatLoss <= 0 || flowM3h < 1e-6) return outsideTemp;
  let lo = outsideTemp, hi = supplyTemp - 0.05;
  if (hi <= lo) return lo;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    const { heatW } = computeRadiatorHeat(flowM3h, supplyTemp, mid, nominalPower, exponent);
    if (heatW > roomHeatLoss * (mid - outsideTemp)) lo = mid; else hi = mid;
    if (hi - lo < 0.01) break;
  }
  return (lo + hi) / 2;
}

/** Calculate power from an external heat source at a given time point [W].
 *  Returns 0 if no active interval matches the given time. */
export function getExternalHeatPowerAtTime(source: ExternalHeatSource, timeSeconds: number): number {
  for (const entry of source.entries) {
    if (timeSeconds >= entry.startTime && timeSeconds < entry.endTime) {
      return entry.powerW;
    }
  }
  return 0;
}
