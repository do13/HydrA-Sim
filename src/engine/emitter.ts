/**
 * Gemeinsame Schnittstelle der Heizflächen (Heizkörper nach EN 442,
 * Fußbodenheizung nach EN 1264).
 */

import type { RadiatorData } from '../types';
import { computeRadiatorHeat } from './thermodynamics';
import { computeFloorHeat, isFloorHeating, floorPartOf } from './floorHeating';

export interface EmitterHeatResult {
  /** Vom Heizwasser abgegebene Leistung [W]. */
  heatW: number;
  /**
   * An den Raum abgegebene Leistung [W]. Beim Heizkörper identisch mit
   * `heatW`, bei der Fußbodenheizung puffert der Estrich die Differenz.
   */
  roomHeatW: number;
  returnTemp: number;
  /** Fußbodenheizung: Estrichtemperatur [°C]. */
  screedTemp?: number;
  /** Fußbodenheizung: mittlere Oberflächentemperatur [°C]. */
  surfaceTemp?: number;
  /** Rücklauf-Fußbodenheizung: Rücklauf des Heizkörpers = Vorlauf der Fläche [°C]. */
  radiatorReturnTemp?: number;
  /** Rücklauf-Fußbodenheizung: Anteil des Heizkörpers an der Raumleistung [W]. */
  radiatorHeatW?: number;
  /** Rücklauf-Fußbodenheizung: Anteil der Fläche an der Raumleistung [W]. */
  floorRoomHeatW?: number;
}

/**
 * Wärmeabgabe einer Heizfläche.
 *
 * @param screedTemp nur Fußbodenheizung: Estrichtemperatur aus der Simulation.
 *   Fehlt sie, wird der stationäre Zustand gerechnet.
 */
export function computeEmitterHeat(
  d: RadiatorData,
  flowM3h: number,
  supplyTemp: number,
  roomTemp: number,
  screedTemp?: number,
): EmitterHeatResult {
  if (isFloorHeating(d)) return computeFloorHeat(d, flowM3h, supplyTemp, roomTemp, screedTemp);
  const r = computeRadiatorHeat(flowM3h, supplyTemp, roomTemp, d.nominalPower, d.exponent as number | undefined);
  const floor = floorPartOf(d);
  if (!floor) return { heatW: r.heatW, roomHeatW: r.heatW, returnTemp: r.returnTemp };

  // Rücklauf-Fußbodenheizung: dasselbe Wasser durchströmt danach die Fläche,
  // ihr Vorlauf ist der Heizkörperrücklauf. Beide heizen denselben Raum.
  // Gibt der Heizkörper nichts ab (Vorlauf nicht über Raumtemperatur), meldet
  // EN 442 die Raumtemperatur als Rücklauf – das Wasser kommt dann aber mit
  // der Vorlauftemperatur an der Fläche an.
  const floorSupply = r.heatW > 0 ? r.returnTemp : supplyTemp;
  const f = computeFloorHeat(floor, flowM3h, floorSupply, roomTemp, screedTemp);
  return {
    heatW: r.heatW + f.heatW,
    roomHeatW: r.heatW + f.roomHeatW,
    returnTemp: f.returnTemp,
    screedTemp: f.screedTemp,
    surfaceTemp: f.surfaceTemp,
    radiatorReturnTemp: floorSupply,
    radiatorHeatW: r.heatW,
    floorRoomHeatW: f.roomHeatW,
  };
}
