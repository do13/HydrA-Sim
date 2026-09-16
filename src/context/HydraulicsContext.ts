import { createContext, useContext } from 'react';
import type { HydraulicResult } from '../engine/hydraulics';

export const HydraulicsContext = createContext<HydraulicResult | null>(null);

export function useHydraulics(): HydraulicResult | null {
  return useContext(HydraulicsContext);
}
