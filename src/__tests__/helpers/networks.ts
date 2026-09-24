import type { HydraNode, PipeEdgeData, GlobalParams } from '../../types';
import { solveHydraulics } from '../../engine/hydraulics';
import { runSimulation } from '../../engine/simulation';
import building1 from '../../../examples/building1.json';
import externalHeat from '../../../examples/external_heat.json';
import highEff from '../../../examples/high_efficiency_pump.json';
import withZeta from '../../../examples/with_zeta_values.json';
import standardProject from '../../../examples/hydra-sim-standardprojekt.json';

export type Net = { nodes: HydraNode[]; edges: PipeEdgeData[]; globalParams: GlobalParams };

/**
 * Startnetz der Anwendung: das **Standardprojekt** aus `examples/`
 * (`hydra-sim-standardprojekt.json`). Die Anwendung lädt genau diese Datei beim
 * Start, deshalb deckt der Regressionsfall dasselbe Netz ab.
 */
export const appInitial: Net = standardProject as unknown as Net;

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
