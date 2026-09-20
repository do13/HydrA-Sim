import { createContext, useContext } from 'react';
import type { TopologyInfo } from '../engine/topology';

/**
 * Topologische Auswertung des Netzes (Rollen der Leitungen, VL-/RL-Ketten,
 * Verdrahtungswarnungen). Wird in `App.tsx` berechnet und von den
 * Darstellungskomponenten (Kanten, Knoten, Warnbanner) genutzt.
 */
export const TopologyContext = createContext<TopologyInfo | null>(null);

export function useTopology(): TopologyInfo | null {
  return useContext(TopologyContext);
}
