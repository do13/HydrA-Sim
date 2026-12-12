/**
 * Pumpenkennlinie: Förderhöhe über Volumenstrom.
 *
 * Zwei Quellen:
 * - **Näherung** aus maximaler Förderhöhe und Leistung (Parabel + Leistungsgrenze),
 *   siehe `pumpPhysicalMaxHead` – das bisherige Verhalten.
 * - **Herstellerkennlinie** aus Wertepaaren (Volumenstrom, Förderhöhe), linear
 *   interpoliert. Vor dem ersten Punkt gilt dessen Förderhöhe (Nullförderhöhe);
 *   hinter dem letzten Punkt wird das letzte Segment bis zur Förderhöhe 0
 *   verlängert – die Kurve endet stetig, statt abrupt auf 0 zu springen.
 */

import type { PumpCurvePoint } from '../types';

export interface PumpEnvelope {
  /** Förderhöhe [Pa] bei Volumenstrom [m³/h]. Nicht steigend in Q. */
  headPa(flowM3h: number): number;
  /** Förderhöhe bei Nullförderung [Pa]. */
  maxHeadPa: number;
  /** Volumenstrom [m³/h], bei dem die Förderhöhe 0 erreicht (Kurvenende). */
  zeroFlowM3h: number;
}

/**
 * Gültige Kennlinie: endliche Werte, nach Volumenstrom sortiert, doppelte
 * Volumenströme entfernt, Förderhöhe nicht steigend (Ausreißer werden auf den
 * Vorgänger begrenzt, damit der Betriebspunkt eindeutig bleibt).
 * `undefined` bei weniger als 2 Punkten.
 */
export function normalizePumpCurve(points: readonly PumpCurvePoint[] | undefined): PumpCurvePoint[] | undefined {
  if (!points) return undefined;
  const sorted = points
    .filter(p => Number.isFinite(p.flowM3h) && Number.isFinite(p.headPa) && p.flowM3h >= 0 && p.headPa >= 0)
    .slice()
    .sort((a, b) => a.flowM3h - b.flowM3h);
  const out: PumpCurvePoint[] = [];
  for (const p of sorted) {
    if (out.length && Math.abs(p.flowM3h - out[out.length - 1].flowM3h) < 1e-9) continue;
    const prevHead = out.length ? out[out.length - 1].headPa : Infinity;
    out.push({ flowM3h: p.flowM3h, headPa: Math.min(p.headPa, prevHead) });
  }
  return out.length >= 2 ? out : undefined;
}

/** Förderhöhe [Pa] einer (normalisierten) Kennlinie bei Volumenstrom [m³/h]. */
export function pumpCurveHeadPa(curve: readonly PumpCurvePoint[], flowM3h: number): number {
  const Q = Math.max(0, flowM3h);
  if (Q <= curve[0].flowM3h) return curve[0].headPa;
  for (let i = 1; i < curve.length; i++) {
    const a = curve[i - 1], b = curve[i];
    if (Q <= b.flowM3h) {
      const t = (Q - a.flowM3h) / (b.flowM3h - a.flowM3h);
      return a.headPa + t * (b.headPa - a.headPa);
    }
  }
  // Hinter dem letzten Punkt: letztes Segment bis 0 verlängern
  const a = curve[curve.length - 2], b = curve[curve.length - 1];
  const slope = (b.headPa - a.headPa) / (b.flowM3h - a.flowM3h);
  if (slope >= 0) return 0; // flaches Ende: keine Angabe jenseits des letzten Punkts
  return Math.max(0, b.headPa + slope * (Q - b.flowM3h));
}

/** Volumenstrom [m³/h], bei dem die Kennlinie die Förderhöhe 0 erreicht. */
export function pumpCurveZeroFlow(curve: readonly PumpCurvePoint[]): number {
  const last = curve[curve.length - 1];
  if (last.headPa <= 0) {
    // erster Punkt mit Förderhöhe 0
    return curve.find(p => p.headPa <= 0)!.flowM3h;
  }
  const a = curve[curve.length - 2];
  const slope = (last.headPa - a.headPa) / (last.flowM3h - a.flowM3h);
  return slope < 0 ? last.flowM3h - last.headPa / slope : last.flowM3h;
}

/** Näherung aus maximaler Förderhöhe [m] und Leistung [W] (Parabel + Leistungsgrenze). */
export function pumpPhysicalMaxHead(maxHead_m: number, maxPower_W: number, flowM3h: number): number {
  const p_max_Pa = maxHead_m * 10000;
  const Q_m3s = flowM3h / 3600;
  const Q_rated_m3s = maxPower_W / p_max_Pa;
  const quadraticHead = p_max_Pa * Math.max(0, 1 - Math.pow(Q_m3s / Q_rated_m3s, 2));
  const powerLimitHead = flowM3h > 0.0001 ? (maxPower_W / Q_m3s) : p_max_Pa;
  return Math.min(quadraticHead, powerLimitHead);
}

/**
 * Kennlinie einer Pumpe: Herstellerkennlinie, falls vorhanden, sonst die
 * Näherung aus Förderhöhe und Leistung. `undefined`, wenn weder noch.
 */
export function pumpEnvelope(
  maxHead_m: number | undefined,
  maxPower_W: number | undefined,
  curvePoints?: readonly PumpCurvePoint[],
): PumpEnvelope | undefined {
  const curve = normalizePumpCurve(curvePoints);
  if (curve) {
    return {
      headPa: q => pumpCurveHeadPa(curve, q),
      maxHeadPa: curve[0].headPa,
      zeroFlowM3h: pumpCurveZeroFlow(curve),
    };
  }
  if (!maxHead_m || !maxPower_W || maxHead_m <= 0 || maxPower_W <= 0) return undefined;
  const pMax = maxHead_m * 10000;
  return {
    headPa: q => pumpPhysicalMaxHead(maxHead_m, maxPower_W, q),
    maxHeadPa: pMax,
    zeroFlowM3h: (maxPower_W / pMax) * 3600,
  };
}

/**
 * Schnittpunkt Kennlinie ∩ Anlagenkennlinie Δp = R·Q² (Bisektion – robust auch
 * bei Knicken einer Herstellerkennlinie).
 */
export function intersectPumpEnvelope(env: PumpEnvelope, R_system: number): { Q_m3s: number; pumpPressure: number } {
  const R = Math.max(1e-6, R_system);
  let lo = 0, hi = Math.max(1e-9, env.zeroFlowM3h) / 3600;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (env.headPa(mid * 3600) - R * mid * mid > 0) lo = mid; else hi = mid;
    if (hi - lo < 1e-12) break;
  }
  const Q = (lo + hi) / 2;
  return { Q_m3s: Q, pumpPressure: env.headPa(Q * 3600) };
}

/** Panasonic Aquarea L (9 kW, Hydromodul WH-SDC0509L3E5): Restförderhöhe bei Max-Duty. */
export const PUMP_CURVE_PRESETS: { id: string; label: string; source: string; points: PumpCurvePoint[] }[] = [
  {
    id: 'panasonic-aquarea-l-9kw',
    label: 'Panasonic Aquarea L 9 kW (WH-SDC0509L3E5) – Max-Duty',
    source: 'Panasonic Service Manual Aquarea L R290 Hydrobox, S. 146 (aus Diagramm abgelesen, ±2 kPa; Restförderhöhe inkl. Außengerät und 5 m Verbindungsleitung Ø25)',
    points: [
      [0, 127], [10, 125], [15, 119], [20, 107], [25, 90], [30, 67], [35, 38],
    ].map(([lpm, kPa]) => ({ flowM3h: lpm * 0.06, headPa: kPa * 1000 })),
  },
];
