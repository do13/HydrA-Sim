import { solveHydraulics, thermostatPos } from './hydraulics';
import { computeRadiatorHeat, getExternalHeatPowerAtTime } from './thermodynamics';
import { stepBuffer, generatorOutletTemp, generatorOnOffPower } from './bufferStorage';
import type { HydraNode, PipeEdgeData, GlobalParams, SourceData, RadiatorData, BufferSourceData } from '../types';

// ── Public types ──────────────────────────────────────────────────────────────

export interface SimDataPoint {
  time: number;
  radiators: {
    nodeId: string;
    label: string;
    roomTemp: number;
    heatW: number;
    flowM3h: number;
    valvePos: number;
    returnTemp: number;
    availablePressurePa: number;
  }[];
  totalFlowM3h: number;
  hydraulic: {
    edgeFlows: Record<string, number>;
    edgePressureDrops: Record<string, number>;
    nodePressures: Record<string, number>;
    nodeReturnTemps: Record<string, number>;
    pumpPressurePa: number;
  };
  buffer?: {
    layerTemps: number[];     // [bottom … top]
    topTemp: number;
    bottomTemp: number;
    generatorPowerW: number;
    primaryFlowM3h: number;
    generatorOn: boolean;
  };
}

export type SimulationResult = SimDataPoint[];

const MAX_STEPS = 5000;

export interface RunSimResult {
  result: SimulationResult;
  truncated: boolean;
  error?: string;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Volume-flow-weighted average return temperature from all radiators [°C]. */
function avgReturnTemp(
  radData: SimDataPoint['radiators'],
  fallback: number
): number {
  const totalFlow = radData.reduce((s, r) => s + r.flowM3h, 0);
  if (totalFlow < 1e-9) return fallback;
  return radData.reduce((s, r) => s + r.returnTemp * r.flowM3h, 0) / totalFlow;
}

/** Calculate total external heat power [W] for a radiator from all assigned external heat sources. */
function getTotalExternalHeatPower(
  radiatorData: RadiatorData,
  globalParams: GlobalParams,
  timeSeconds: number
): number {
  const sourceIds = radiatorData.externalHeatSourceIds ?? [];
  let totalPowerW = 0;
  for (const sourceId of sourceIds) {
    const source = globalParams.externalHeatSources.find(s => s.id === sourceId);
    if (source) {
      totalPowerW += getExternalHeatPowerAtTime(source, timeSeconds);
    }
  }
  return totalPowerW;
}

// ── Main simulation ───────────────────────────────────────────────────────────

export function runSimulation(
  nodes: HydraNode[],
  edges: PipeEdgeData[],
  globalParams: GlobalParams
): RunSimResult {
  const radiatorNodes = nodes.filter(n => n.type === 'radiator');
  if (radiatorNodes.length === 0) return { result: [], truncated: false, error: 'Keine Heizkörper im Netz' };

  // ── Heat-source detection ─────────────────────────────────────────────────
  const bufferNode = nodes.find(n => n.type === 'buffer-source');
  const sourceNode = nodes.find(n => n.type === 'source');
  const fixedSupplyTemp = (sourceNode?.data as SourceData)?.supplyTemp ?? 70;

  // Buffer simulation state
  const bufferData = bufferNode?.data as BufferSourceData | undefined;
  const bufferTemps: number[] = bufferData
    ? Array(bufferData.bufferLayers).fill(bufferData.bufferInitTemp)
    : [];
  let generatorOn = false;

  // Helper: current supply temperature (buffer top or fixed source)
  const getSupplyTemp = () =>
    bufferTemps.length > 0 ? bufferTemps[bufferTemps.length - 1] : fixedSupplyTemp;

  // ── Pipe water thermal capacity per radiator ──────────────────────────────
  const pipeCapPerRad = new Map<string, number>();
  {
    const initTemps = new Map<string, number>(
      radiatorNodes.map(n => [n.id, (n.data as RadiatorData).roomStartTemp])
    );
    const initResult = solveHydraulics(nodes, edges, initTemps, { supplyTemp: getSupplyTemp() });
    for (const rf of initResult.radiatorFlows) {
      pipeCapPerRad.set(rf.nodeId, rf.upstreamPipeCapWh);
    }
  }

  // ── Thermostat sensor state (first-order lag) ─────────────────────────────
  const roomTemps = new Map<string, number>(
    radiatorNodes.map(n => [n.id, (n.data as RadiatorData).roomStartTemp])
  );
  const sensedTemp = new Map<string, number>(
    radiatorNodes.map(n => [n.id, (n.data as RadiatorData).roomStartTemp])
  );

  const dt = globalParams.timeStep;
  const stepsToRun = Math.min(Math.ceil(globalParams.simDuration / dt), MAX_STEPS);
  const truncated = Math.ceil(globalParams.simDuration / dt) > MAX_STEPS;
  const result: SimulationResult = [];

  for (let step = 0; step <= stepsToRun; step++) {
    const supplyTemp = getSupplyTemp();

    // 1. Sensor low-pass filter (TRV wax element thermal lag)
    const tau = globalParams.valveActuatorTime;
    for (const n of radiatorNodes) {
      const actual = roomTemps.get(n.id) ?? (n.data as RadiatorData).roomStartTemp;
      sensedTemp.set(n.id,
        tau > 0
          ? Math.exp(-dt / tau) * sensedTemp.get(n.id)! + (1 - Math.exp(-dt / tau)) * actual
          : actual
      );
    }

    // 2. Valve positions from filtered temperature
    const valvePositions = new Map<string, number>(
      radiatorNodes.map(n => [n.id, thermostatPos(n.data as RadiatorData, sensedTemp.get(n.id)!)])
    );

    // 3. Hydraulic solve
    const hydraulics = solveHydraulics(nodes, edges, roomTemps, { supplyTemp, valvePositions });
    if (hydraulics.error && step === 0) return { result: [], truncated: false, error: hydraulics.error };

    // 4. Thermal state for each radiator
    const radData = radiatorNodes.map(n => {
      const d = n.data as RadiatorData;
      const roomTemp = roomTemps.get(n.id) ?? d.roomStartTemp;
      const radFlow = hydraulics.radiatorFlows.find(r => r.nodeId === n.id);
      const flowM3h = radFlow?.flowM3h ?? 0;
      const { heatW, returnTemp } = computeRadiatorHeat(flowM3h, supplyTemp, roomTemp, d.nominalPower);
      return {
        nodeId: n.id, label: d.label, roomTemp, heatW, flowM3h,
        valvePos: valvePositions.get(n.id) ?? 0,
        returnTemp,
        availablePressurePa: radFlow?.availablePressurePa ?? 0,
      };
    });

    // 5. Buffer snapshot for data point
    let bufferSnap: SimDataPoint['buffer'];
    if (bufferData && bufferTemps.length > 0) {
      bufferSnap = {
        layerTemps: [...bufferTemps],
        topTemp: bufferTemps[bufferTemps.length - 1],
        bottomTemp: bufferTemps[0],
        generatorPowerW: generatorOn ? bufferData.generatorPower : 0,
        primaryFlowM3h: bufferData.primaryFlow,
        generatorOn,
      };
    }

    result.push({
      time: step * dt,
      radiators: radData,
      totalFlowM3h: hydraulics.totalFlowM3h,
      hydraulic: {
        edgeFlows: Object.fromEntries(hydraulics.edgeFlows),
        edgePressureDrops: Object.fromEntries(hydraulics.edgePressureDrops),
        nodePressures: Object.fromEntries(hydraulics.nodePressures),
        nodeReturnTemps: Object.fromEntries(hydraulics.nodeReturnTemps),
        pumpPressurePa: hydraulics.pumpPressurePa,
      },
      buffer: bufferSnap,
    });
    if (step === stepsToRun) break;

    // 6. Room temperature update (Euler forward)
    for (const n of radiatorNodes) {
      const d = n.data as RadiatorData;
      const roomTemp = roomTemps.get(n.id)!;
      const entry = radData.find(r => r.nodeId === n.id)!;
      const C_eff = d.roomHeatCapacity + (pipeCapPerRad.get(n.id) ?? 0);
      const externalHeatW = getTotalExternalHeatPower(d, globalParams, step * dt);
      roomTemps.set(n.id,
        roomTemp + dt * (entry.heatW + externalHeatW - d.roomHeatLoss * (roomTemp - globalParams.outsideTemp)) / (C_eff * 3600)
      );
    }

    // 7. Buffer update (only if buffer-source node present)
    if (bufferData && bufferTemps.length > 0) {
      const Q_sec = hydraulics.totalFlowM3h / 3600; // m³/s
      const T_sec_return = avgReturnTemp(radData, bufferTemps[0]);
      const Q_prim = bufferData.primaryFlow / 3600; // m³/s

      // Generator power decision
      if (bufferData.generatorMode === 'on-off') {
        const { power, on } = generatorOnOffPower(bufferTemps[bufferTemps.length - 1], generatorOn, bufferData);
        generatorOn = on;
        const T_prim_in = generatorOutletTemp(bufferTemps[0], Q_prim, power);
        stepBuffer(bufferTemps, Q_prim, Q_sec, T_prim_in, T_sec_return, dt, {
          volume: bufferData.bufferVolume / 1000, // L → m³
          nLayers: bufferData.bufferLayers,
          diameter: Math.sqrt(bufferData.bufferVolume / 1000 / (Math.PI * 2)), // rough estimate
          heatLossUA: bufferData.bufferHeatLoss,
          ambientTemp: globalParams.outsideTemp + 20, // assume indoor location
          turbulenceFactor: bufferData.turbulenceFactor,
        });
      } else {
        // Constant mode
        generatorOn = true;
        const T_prim_in = generatorOutletTemp(bufferTemps[0], Q_prim, bufferData.generatorPower);
        stepBuffer(bufferTemps, Q_prim, Q_sec, T_prim_in, T_sec_return, dt, {
          volume: bufferData.bufferVolume / 1000,
          nLayers: bufferData.bufferLayers,
          diameter: Math.sqrt(bufferData.bufferVolume / 1000 / (Math.PI * 2)),
          heatLossUA: bufferData.bufferHeatLoss,
          ambientTemp: globalParams.outsideTemp + 20,
          turbulenceFactor: bufferData.turbulenceFactor,
        });
      }
    }
  }

  return { result, truncated };
}
