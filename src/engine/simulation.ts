import { solveHydraulics, thermostatPos } from './hydraulics';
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
    valvePos: number; // 0–1 (after rate limiting)
    returnTemp: number;
    availablePressurePa: number;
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

  // Pre-compute upstream pipe water thermal capacity per radiator (constant for a given network)
  const pipeCapPerRad = new Map<string, number>();
  {
    const initResult = solveHydraulics(nodes, edges, roomTemps, { supplyTemp });
    for (const rf of initResult.radiatorFlows) {
      pipeCapPerRad.set(rf.nodeId, rf.upstreamPipeCapWh);
    }
  }

  // Sensor thermal lag: the TRV wax element perceives a low-pass filtered room temperature.
  // τ = valveActuatorTime prevents the controller from reacting to fast oscillations.
  const sensedTemp = new Map<string, number>(
    radiatorNodes.map(n => [n.id, (n.data as RadiatorData).roomStartTemp])
  );

  const dt = globalParams.timeStep;
  const totalSteps = Math.ceil(globalParams.simDuration / dt);
  const truncated = totalSteps > MAX_STEPS;
  const stepsToRun = Math.min(totalSteps, MAX_STEPS);
  const result: SimulationResult = [];

  for (let step = 0; step <= stepsToRun; step++) {
    // 1. Update sensor temperature (first-order lag with τ = valveActuatorTime)
    const tau = globalParams.valveActuatorTime;
    for (const n of radiatorNodes) {
      const actual = roomTemps.get(n.id) ?? (n.data as RadiatorData).roomStartTemp;
      if (tau > 0) {
        const alpha = Math.exp(-dt / tau);
        sensedTemp.set(n.id, alpha * sensedTemp.get(n.id)! + (1 - alpha) * actual);
      } else {
        sensedTemp.set(n.id, actual);
      }
    }

    // 2. Valve position from filtered temperature (no separate rate limiting needed)
    const valvePositions = new Map<string, number>();
    for (const n of radiatorNodes) {
      const d = n.data as RadiatorData;
      valvePositions.set(n.id, thermostatPos(d, sensedTemp.get(n.id)!));
    }

    // 3. Hydraulic solve with thermostat valve positions
    const hydraulics = solveHydraulics(nodes, edges, roomTemps, { supplyTemp, valvePositions });
    if (hydraulics.error && step === 0) {
      return { result: [], truncated: false, error: hydraulics.error };
    }

    // 4. Compute thermal state for this time step
    const radData = radiatorNodes.map(n => {
      const d = n.data as RadiatorData;
      const roomTemp = roomTemps.get(n.id) ?? d.roomStartTemp;
      const radFlow = hydraulics.radiatorFlows.find(r => r.nodeId === n.id);
      const flowM3h = radFlow?.flowM3h ?? 0;
      const { heatW, returnTemp } = computeRadiatorHeat(flowM3h, supplyTemp, roomTemp, d.nominalPower);
      return {
        nodeId: n.id,
        label: d.label,
        roomTemp,
        heatW,
        flowM3h,
        valvePos: valvePositions.get(n.id) ?? 0,
        returnTemp,
        availablePressurePa: radFlow?.availablePressurePa ?? 0,
      };
    });

    result.push({ time: step * dt, radiators: radData, totalFlowM3h: hydraulics.totalFlowM3h });
    if (step === stepsToRun) break;

    // 5. Euler forward — effective heat capacity includes upstream pipe water
    for (const n of radiatorNodes) {
      const d = n.data as RadiatorData;
      const roomTemp = roomTemps.get(n.id)!;
      const entry = radData.find(r => r.nodeId === n.id)!;
      const C_eff = d.roomHeatCapacity + (pipeCapPerRad.get(n.id) ?? 0); // Wh/K
      const dTdt = (entry.heatW - d.roomHeatLoss * (roomTemp - globalParams.outsideTemp))
                  / (C_eff * 3600); // K/s
      roomTemps.set(n.id, roomTemp + dt * dTdt);
    }
  }

  return { result, truncated };
}
