import { createContext, useContext } from 'react';
import type { SimDataPoint } from '../engine/simulation';

interface TimelineContextValue {
  point: SimDataPoint | null;
}

export const SimTimelineContext = createContext<TimelineContextValue>({ point: null });

export function useTimeline(): TimelineContextValue {
  return useContext(SimTimelineContext);
}
