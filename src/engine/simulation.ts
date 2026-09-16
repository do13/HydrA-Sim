import { solveHydraulics } from './hydraulics';
import { computeRadiatorHeat } from './thermodynamics';
import type { HydraNode, PipeEdgeData, GlobalParams, SourceData, RadiatorData } from '../types';

export interface SimDataPoint {
  time: number; // seconds
  radiators: {
    nodeId: string;
    label: string;
    roomTemp: number;
    heatW: number;
    flowM3h: number;
    valvePos: number; // 0–1
    returnTemp: number;
  }[];
  totalFlowM3h: number;
}

export type SimulationResult = SimDataPoint[];

const MAX_STEPS = 5000;

export interface RunSimResult {
  result: SimulationResult;
  truncated: boolean;
  error?: string;
}

export function runSimulation(
  nodes: HydraNode[],
  edges: PipeEdgeData[],
  globalParams: GlobalParams
): RunSimResult {
  const radiatorNodes = nodes.filter(n => n.type === 'radiator');
  if (radiatorNodes.length === 0) return { result: [], truncated: false, error: 'Keine Heizkörper im Netz' };

  const sourceNode = nodes.find(n => n.type === 'source');
  const supplyTemp = (sourceNode?.data as SourceData)?.supplyTemp ?? 70;

  const roomTemps = new Map<string, number>(
    radiatorNodes.map(n => [n.id, (n.data as RadiatorData).roomStartTemp])
  );

  const dt = globalParams.timeStep; // seconds
  const totalSteps = Math.ceil(globalParams.simDuration / dt);
  const truncated = totalSteps > MAX_STEPS;
  const stepsToRun = Math.min(totalSteps, MAX_STEPS);
  const result: SimulationResult = [];

  for (let step = 0; step <= stepsToRun; step++) {
    const hydraulics = solveHydraulics(nodes, edges, roomTemps);
    if (hydraulics.error && step === 0) {
      return { result: [], truncated: false, error: hydraulics.error };
    }

    const radData = radiatorNodes.map(n => {
      const d = n.data as RadiatorData;
      const roomTemp = roomTemps.get(n.id) ?? d.roomStartTemp;
      const radFlow = hydraulics.radiatorFlows.find(r => r.nodeId === n.id);
      const flowM3h = radFlow?.flowM3h ?? 0;
      const { heatW, returnTemp } = computeRadiatorHeat(flowM3h, supplyTemp, roomTemp, d.nominalPower);
      const valvePos = Math.min(1, Math.max(0, (d.targetTemp - roomTemp) / d.proportionalBand));
      return { nodeId: n.id, label: d.label, roomTemp, heatW, flowM3h, valvePos, returnTemp };
    });

    result.push({ time: step * dt, radiators: radData, totalFlowM3h: hydraulics.totalFlowM3h });

    if (step === stepsToRun) break;

    // Euler forward integration of room temperatures
    for (const n of radiatorNodes) {
      const d = n.data as RadiatorData;
      const roomTemp = roomTemps.get(n.id)!;
      const entry = radData.find(r => r.nodeId === n.id)!;
      const dTdt = (entry.heatW - d.roomHeatLoss * (roomTemp - globalParams.outsideTemp))
                  / (d.roomHeatCapacity * 3600); // K/s
      roomTemps.set(n.id, roomTemp + dt * dTdt);
    }
  }

  return { result, truncated };
}
