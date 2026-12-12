/**
 * Fußbodenheizung (Nasssystem, Bauart A nach EN 1264) – vereinfachtes
 * Zwei-Knoten-Modell.
 *
 *     Heizwasser ──(R_RE)──► Estrich T_E ──(R_λB + 1/α)──► Raum T_i
 *
 * - **Wasser → Estrich**: Wärmeübergang Rohr/Estrich, abhängig vom
 *   Verlegeabstand (Widerstand `R_RE`). Das Wasser kühlt sich entlang des
 *   Heizkreises exponentiell auf die Estrichtemperatur ab (ε-NTU):
 *   $T_{RL} = T_E + (T_{VL} - T_E)\,e^{-NTU}$, $NTU = U_{RE} A / (\dot m c_p)$.
 * - **Estrich → Raum**: Bodenbelag `R_λB` und Wärmeübergang an der Oberfläche
 *   $\alpha \approx 10{,}8\,\text{W/(m²K)}$ (Basiskennlinie EN 1264 linearisiert).
 * - **Estrich als Speicher**: $C_E = A \cdot d \cdot \rho c$ (Zementestrich
 *   ρc ≈ 2 MJ/(m³K)). Diese Masse macht die Fußbodenheizung träge
 *   (Zeitkonstante typisch mehrere Stunden).
 *
 * Im stationären Fall (kein Estrichzustand vorgegeben) gilt die Reihenschaltung
 * beider Widerstände; daraus folgt die Wärmeübertragungskennzahl
 * $K_H = 1 / (R_{RE} + R_{λB} + 1/\alpha)$ – Größenordnung wie in EN 1264
 * (z. B. VA 15 cm, R_λB 0,05 → K_H ≈ 4,8 W/(m²K)).
 *
 * **Selbstregeleffekt**: Die Leistung hängt am Abstand Estrich–Raum. Wird der
 * Raum (z. B. durch Sonne) wärmer, sinkt die Abgabe von selbst deutlich.
 *
 * ## Fräsystem (nachträglich eingefräst)
 *
 * Das Rohr liegt dicht unter der Oberfläche (nur Verguss + Ausgleichsmasse
 * darüber). Der Bestandsestrich liegt **darunter** und ist als Speicher seitlich
 * angekoppelt – er sitzt nicht mehr zwischen Rohr und Raum:
 *
 *     Heizwasser ──(R_RE)──► Rohrebene T_P ──(R_λB + 1/α)──► Raum
 *                                 │
 *                              (R_E) ── Estrich T_E (Speicher)
 *
 * - `R_RE` = Verteilung zwischen den Rohren (wie Nassestrich) + Überdeckung
 *   `s_ü / λ_ü` statt der ~45 mm Estrich über dem Rohr.
 * - `R_E` = halbe Estrichdicke / λ_Estrich (Rohrebene → Speichermitte).
 *
 * Stationär (Estrich im Gleichgewicht) fließt nichts in den Speicher – die
 * Kennlinie ist dann die Reihenschaltung `R_RE + R_λB + 1/α`. Dynamisch erreicht
 * die Wärme die Oberfläche, bevor der Estrich durchgewärmt ist: das Fräsystem
 * reagiert schneller als der Nassestrich.
 */

import type { RadiatorData } from '../types';

/** Wärmeübergangskoeffizient Fußbodenoberfläche → Raum [W/(m²K)]. */
export const FLOOR_SURFACE_ALPHA = 10.8;
/** Volumetrische Wärmekapazität Zementestrich [J/(m³K)]. */
export const SCREED_RHO_C = 2000 * 1000;
/** Max. Oberflächentemperatur in der Aufenthaltszone nach EN 1264 [°C]. */
export const FLOOR_SURFACE_MAX_TEMP = 29;

const RHO = 975;    // kg/m³
const CP = 4180;    // J/(kg·K)

/** Überdeckung über dem Rohr beim Nassestrich, in `pipeScreedResistance` enthalten [m]. */
const WET_COVER_M = 0.045;
/** Wärmeleitfähigkeit Zementestrich [W/(mK)]. */
export const SCREED_LAMBDA = 1.2;
/** Wärmeleitfähigkeit Verguss / Ausgleichsmasse / Fliesenkleber über dem Rohr [W/(mK)]. */
export const MILLED_COVER_LAMBDA = 0.9;
/** Untergrenze des Widerstands Wasser → Rohrebene [m²K/W] (Rohrwand + Wasser). */
const MIN_PIPE_RESISTANCE = 0.008;

/** Standardwerte einer neuen Fußbodenheizfläche. */
export const FLOOR_DEFAULTS = {
  floorArea: 15,            // m²
  pipeSpacingCm: 15,        // cm
  floorCoveringR: 0.05,     // m²K/W (z. B. dünner Teppich / Parkett ≈ 0,05–0,1; Fliesen ≈ 0,01)
  screedThicknessCm: 6.5,   // cm
  loopInnerDiameterMm: 12,  // mm (Rohr 16 × 2)
  supplyLineLengthM: 5,     // m Anbindeleitung je Richtung (Verteiler → Raum)
  pipeCoverMm: 5,           // mm Fräsystem: Verguss über dem Rohr + Ausgleichsmasse
} as const;

/** Wärmeleitwiderstand Rohrebene → Estrich [m²K/W] in Abhängigkeit vom Verlegeabstand. */
export function pipeScreedResistance(pipeSpacingCm: number): number {
  // Angepasst an typische K_H-Werte der EN 1264 (VA 10 → 0,046 … VA 20 → 0,086)
  const va = Math.min(35, Math.max(5, pipeSpacingCm));
  return 0.046 + (va - 10) * 0.004;
}

/**
 * Widerstand Wasser → Rohrebene beim Fräsystem [m²K/W]: Verteilung zwischen den
 * Rohren wie beim Nassestrich, aber mit der dünnen Überdeckung statt 45 mm Estrich.
 */
export function milledPipeResistance(pipeSpacingCm: number, pipeCoverMm: number): number {
  const spreading = pipeScreedResistance(pipeSpacingCm) - WET_COVER_M / SCREED_LAMBDA;
  const cover = Math.max(0, pipeCoverMm) / 1000 / MILLED_COVER_LAMBDA;
  return Math.max(MIN_PIPE_RESISTANCE, spreading + cover);
}

export interface FloorParams {
  area: number;            // m²
  /** Bauart. */
  system: 'wet' | 'milled';
  /**
   * Fräsystem: Wärmeleitwert Rohrebene → Estrich-Speicher [W/K]
   * (0 beim Nassestrich – dort liegt der Speicher in Reihe).
   */
  gScreed: number;
  /** Wärmeleitwert Wasser → Estrich [W/K]. */
  uaWater: number;
  /** Wärmeleitwert Estrich → Raum [W/K]. */
  gRoom: number;
  /** Wärmekapazität des Estrichs [Wh/K]. */
  screedCapWh: number;
  /** Wärmeübertragungskennzahl K_H [W/(m²K)] (stationär, Reihenschaltung). */
  kH: number;
  /** Rohrlänge des Heizkreises [m] (Vor- und Rücklauf, inkl. Anbindung). */
  loopLengthM: number;
  /** Rohr-Innendurchmesser [mm]. */
  loopInnerDiameterMm: number;
  coveringR: number;
}

/** Ist dieser Verbraucher eine Fußbodenheizung? */
export function isFloorHeating(d: RadiatorData): boolean {
  return d.emitterType === 'floor';
}

/** Hat dieser Heizkörper eine Rücklauf-Fußbodenheizung (gleicher Raum)? */
export function hasReturnFloor(d: RadiatorData): boolean {
  return d.emitterType !== 'floor' && !!d.returnFloor;
}

/**
 * Fußbodenheizfläche eines Verbrauchers als eigenständige Heizfläche:
 * die Fußbodenheizung selbst bzw. die Rücklauf-Fußbodenheizung eines
 * Heizkörpers. `undefined`, wenn keine Fußbodenfläche vorhanden ist.
 */
export function floorPartOf(d: RadiatorData): RadiatorData | undefined {
  if (isFloorHeating(d)) return d;
  const rf = d.returnFloor;
  if (!rf || d.emitterType === 'floor') return undefined;
  return {
    label: d.label, nominalPower: 0, kVs: 0, targetTemp: d.targetTemp,
    roomStartTemp: d.roomStartTemp, roomHeatCapacity: d.roomHeatCapacity, roomHeatLoss: d.roomHeatLoss,
    emitterType: 'floor',
    floorSystem: rf.floorSystem, pipeCoverMm: rf.pipeCoverMm,
    floorArea: rf.floorArea, pipeSpacingCm: rf.pipeSpacingCm, floorCoveringR: rf.floorCoveringR,
    screedThicknessCm: rf.screedThicknessCm, screedStartTemp: rf.screedStartTemp,
    loopLengthM: rf.loopLengthM, loopInnerDiameterMm: rf.loopInnerDiameterMm,
  };
}

/** Hat der Verbraucher einen Estrich als Wärmespeicher (Simulationszustand)? */
export function hasScreed(d: RadiatorData): boolean {
  return floorPartOf(d) !== undefined;
}

/** Standardwerte einer neuen Rücklauf-Fußbodenheizung (kleine Fläche, z. B. Bad). */
export const RETURN_FLOOR_DEFAULTS = {
  floorArea: 4,
  pipeSpacingCm: 10,
  floorCoveringR: 0.01,
  screedThicknessCm: 5,
} as const;

/** Standardwerte eines neuen RTB. */
export const RTB_DEFAULTS = {
  enabled: false,
  setpoint: 35,
  pBandK: 2,
  kvs: 1.0,
  sensorTimeS: 120,
} as const;

/** Kennwerte einer Fußbodenheizfläche (mit Standardwerten für fehlende Felder). */
export function floorParams(d: RadiatorData): FloorParams {
  const area = Math.max(0.1, d.floorArea ?? FLOOR_DEFAULTS.floorArea);
  const spacing = d.pipeSpacingCm ?? FLOOR_DEFAULTS.pipeSpacingCm;
  const coveringR = Math.max(0, d.floorCoveringR ?? FLOOR_DEFAULTS.floorCoveringR);
  const thickness = Math.max(1, d.screedThicknessCm ?? FLOOR_DEFAULTS.screedThicknessCm);
  const system = d.floorSystem === 'milled' ? 'milled' : 'wet';
  const rRE = system === 'milled'
    ? milledPipeResistance(spacing, d.pipeCoverMm ?? FLOOR_DEFAULTS.pipeCoverMm)
    : pipeScreedResistance(spacing);
  const rRoom = coveringR + 1 / FLOOR_SURFACE_ALPHA;
  // Fräsystem: Rohrebene → Mitte des Bestandsestrichs darunter
  const rScreed = (thickness / 100 / 2) / SCREED_LAMBDA;
  return {
    area,
    system,
    gScreed: system === 'milled' ? area / rScreed : 0,
    uaWater: area / rRE,
    gRoom: area / rRoom,
    screedCapWh: area * (thickness / 100) * SCREED_RHO_C / 3600,
    kH: 1 / (rRE + rRoom),
    loopLengthM: floorLoopLength(d),
    loopInnerDiameterMm: d.loopInnerDiameterMm ?? FLOOR_DEFAULTS.loopInnerDiameterMm,
    coveringR,
  };
}

/**
 * Rohrlänge des Heizkreises [m]: eingegebener Wert oder Fläche / Verlegeabstand
 * plus Anbindeleitung (hin und zurück).
 */
export function floorLoopLength(d: RadiatorData): number {
  if (typeof d.loopLengthM === 'number' && d.loopLengthM > 0) return d.loopLengthM;
  const area = d.floorArea ?? FLOOR_DEFAULTS.floorArea;
  const spacing = (d.pipeSpacingCm ?? FLOOR_DEFAULTS.pipeSpacingCm) / 100;
  return area / Math.max(0.05, spacing) + 2 * FLOOR_DEFAULTS.supplyLineLengthM;
}

export interface FloorHeatResult {
  /** Vom Heizwasser abgegebene Leistung [W] (Wasser → Estrich). */
  heatW: number;
  /** An den Raum abgegebene Leistung [W] (Estrich → Raum). */
  roomHeatW: number;
  returnTemp: number;
  screedTemp: number;
  /** Mittlere Fußbodenoberflächentemperatur [°C]. */
  surfaceTemp: number;
  /** Fräsystem: Temperatur der Rohrebene [°C]. */
  pipePlaneTemp?: number;
}

/** Wirkungsgrad ε = 1 − e^(−NTU) des Heizkreises bei gegebenem Volumenstrom. */
function effectiveness(p: FloorParams, flowM3h: number): number {
  const mcp = (Math.max(0, flowM3h) / 3600) * RHO * CP;
  if (mcp < 1e-9) return 0;
  return 1 - Math.exp(-p.uaWater / mcp);
}

/**
 * Wärmeströme der Fußbodenheizung.
 *
 * @param screedTemp Estrichtemperatur (Simulationszustand). Fehlt sie, wird der
 *   **stationäre** Zustand gerechnet (Wasser- = Raumleistung).
 */
export function computeFloorHeat(
  d: RadiatorData,
  flowM3h: number,
  supplyTemp: number,
  roomTemp: number,
  screedTemp?: number,
): FloorHeatResult {
  const p = floorParams(d);
  const mcp = (Math.max(0, flowM3h) / 3600) * RHO * CP;
  const eps = effectiveness(p, flowM3h);
  const C = mcp * eps; // W/K: Wasser → Estrich

  if (p.system === 'milled') {
    // Rohrebene ohne eigene Masse: C·(T_VL − T_P) = G·(T_P − T_i) + G_E·(T_P − T_E).
    // Stationär (kein Estrichzustand) fließt nichts in den Speicher (G_E wirkt nicht).
    const gE = screedTemp === undefined ? 0 : p.gScreed;
    const T_Ecalc = screedTemp ?? 0;
    const denom = C + p.gRoom + gE;
    const T_P = denom > 0 ? (C * supplyTemp + p.gRoom * roomTemp + gE * T_Ecalc) / denom : roomTemp;
    const heatW = C * (supplyTemp - T_P);
    const returnTemp = mcp > 1e-9 ? supplyTemp - heatW / mcp : T_P;
    const roomHeatW = p.gRoom * (T_P - roomTemp);
    const surfaceTemp = roomTemp + roomHeatW / (p.area * FLOOR_SURFACE_ALPHA);
    return {
      heatW, roomHeatW, returnTemp,
      screedTemp: screedTemp ?? T_P,
      surfaceTemp,
      pipePlaneTemp: T_P,
    };
  }

  const T_E = screedTemp ?? (C + p.gRoom > 0
    // Stationär: C·(T_VL − T_E) = G·(T_E − T_i)
    ? (C * supplyTemp + p.gRoom * roomTemp) / (C + p.gRoom)
    : roomTemp);

  const heatW = C * (supplyTemp - T_E);
  const returnTemp = mcp > 1e-9 ? supplyTemp - heatW / mcp : T_E;
  const roomHeatW = p.gRoom * (T_E - roomTemp);
  const surfaceTemp = roomTemp + roomHeatW / (p.area * FLOOR_SURFACE_ALPHA);
  return { heatW, roomHeatW, returnTemp, screedTemp: T_E, surfaceTemp };
}
