import type { HydraNode, PipeEdgeData, GlobalParams } from '../../types';
import { solveHydraulics } from '../../engine/hydraulics';
import { runSimulation } from '../../engine/simulation';
import building1 from '../../../examples/building1.json';
import externalHeat from '../../../examples/external_heat.json';
import highEff from '../../../examples/high_efficiency_pump.json';
import withZeta from '../../../examples/with_zeta_values.json';

export type Net = { nodes: HydraNode[]; edges: PipeEdgeData[]; globalParams: GlobalParams };

/**
 * Startnetz der Anwendung (Kopie aus `App.tsx`, damit die Engine-Tests das reale
 * Startnetz als Regressionsfall abdecken).
 */
export const appInitial: Net = {
  nodes: [
    { id: 'source-0', type: 'source', position: { x: 60, y: 210 }, data: { label: 'Wärmequelle', supplyTemp: 50 } },
    { id: 'pump-0', type: 'pump', position: { x: 270, y: 210 }, data: { label: 'Pumpe', mode: 'constant-pressure', constantPressure: 5000, constantFlow: 0.5, maxHead: 6, maxPower: 40 } },
    { id: 'tee-0', type: 'tee', position: { x: 490, y: 222 }, data: { label: 'T-Stück' } },
    { id: 'radiator-0', type: 'radiator', position: { x: 660, y: 110 }, data: { label: 'HK Wohnzimmer', nominalPower: 1500, kVs: 0.4, targetTemp: 20, proportionalBand: 2, roomStartTemp: 18, roomHeatCapacity: 500, roomHeatLoss: 15 } },
    { id: 'radiator-1', type: 'radiator', position: { x: 490, y: 390 }, data: { label: 'HK Schlafzimmer', nominalPower: 1000, kVs: 0.3, targetTemp: 20, proportionalBand: 2, roomStartTemp: 18, roomHeatCapacity: 400, roomHeatLoss: 12 } },
  ] as HydraNode[],
  edges: [
    { id: 'pipe-0', source: 'source-0', target: 'pump-0', type: 'pipe', data: { innerDiameter: 20, length: 2 } },
    { id: 'pipe-1', source: 'pump-0', target: 'tee-0', type: 'pipe', data: { innerDiameter: 18, length: 5 } },
    { id: 'pipe-2', source: 'tee-0', sourceHandle: 'a', target: 'radiator-0', type: 'pipe', data: { innerDiameter: 15, length: 4 } },
    { id: 'pipe-3', source: 'tee-0', sourceHandle: 'b', target: 'radiator-1', type: 'pipe', data: { innerDiameter: 15, length: 6 } },
  ] as PipeEdgeData[],
  globalParams: {
    outsideTemp: -5, simDuration: 36000, timeStep: 60, valveActuatorTime: 600,
    designSupplyTemp: 70, kvsMaxDpRadiator: 10000, kvsMaxFlowRadiator: 0.5,
    kvsMinSpread: 3, externalHeatSources: [],
  },
};

/** Alle Beispielnetze aus `examples/` plus das Startnetz der App. */
export const regressionNets: Record<string, Net> = {
  building1: building1 as unknown as Net,
  external_heat: externalHeat as unknown as Net,
  high_efficiency_pump: highEff as unknown as Net,
  with_zeta_values: withZeta as unknown as Net,
  app_initial: appInitial,
};

/** Kennzahlen eines Netzes – dient als Vergleichsbasis für Regressionsprüfungen. */
export function measureNet(net: Net) {
  const round = (v: number, d = 12) => Number(v.toFixed(d));
  const temps = new Map(
    net.nodes.filter(n => n.type === 'radiator').map(n => [n.id, (n.data as { roomStartTemp: number }).roomStartTemp])
  );
  const h = solveHydraulics(net.nodes, net.edges, temps, { supplyTemp: net.globalParams.designSupplyTemp ?? 70 });
  const sim = runSimulation(net.nodes, net.edges, net.globalParams);
  const last = sim.result[sim.result.length - 1];
  return {
    hyd: {
      error: h.error ?? null,
      totalFlowM3h: round(h.totalFlowM3h),
      pumpPressurePa: round(h.pumpPressurePa),
      flows: h.radiatorFlows.map(f => ({ id: f.nodeId, q: round(f.flowM3h), rl: round(f.returnTemp ?? 0), cap: round(f.upstreamPipeCapWh) })),
      edgeFlows: Object.fromEntries([...h.edgeFlows].map(([k, v]) => [k, round(v)])),
      edgeDp: Object.fromEntries([...h.edgePressureDrops].map(([k, v]) => [k, round(v)])),
      nodePressures: Object.fromEntries([...h.nodePressures].map(([k, v]) => [k, round(v)])),
      nodeReturnTemps: Object.fromEntries([...h.nodeReturnTemps].map(([k, v]) => [k, round(v)])),
    },
    sim: {
      error: sim.error ?? null,
      steps: sim.result.length,
      truncated: sim.truncated,
      last: last ? {
        totalFlowM3h: round(last.totalFlowM3h),
        pumpPressurePa: round(last.hydraulic.pumpPressurePa),
        rads: last.radiators.map(r => ({ id: r.nodeId, room: round(r.roomTemp), heat: round(r.heatW), q: round(r.flowM3h), rl: round(r.returnTemp), vl: round(r.availablePressurePa) })),
        edgeFlows: Object.fromEntries(Object.entries(last.hydraulic.edgeFlows).map(([k, v]) => [k, round(v)])),
        buf: last.buffer ? { top: round(last.buffer.topTemp), bot: round(last.buffer.bottomTemp), p: round(last.buffer.generatorPowerW) } : null,
      } : null,
      balance: sim.balance ? Object.fromEntries(Object.entries(sim.balance).map(([k, v]) => [k, round(v as number)])) : null,
    },
  };
}
