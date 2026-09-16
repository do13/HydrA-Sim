import type { HydraNode, PipeEdgeData, PipeData, RadiatorData, PumpData } from '../types';
import { computeRadiatorHeat } from './thermodynamics';

// ── Physical constants ────────────────────────────────────────────────────────

const WATER_DENSITY = 975; // kg/m³ at ~65 °C
const LAMBDA = 0.03; // fixed Darcy friction factor (turbulent, smooth pipes)
const RHO_CP = 975 * 4180; // J/(m³·K)

// ── Resistance / capacity formulas ────────────────────────────────────────────

function pipeR(data: PipeData): number {
  const L = data.length * 2; // supply + return
  const d = data.innerDiameter / 1000;
  const A = Math.PI * (d / 2) ** 2;
  return LAMBDA * (L / d) * WATER_DENSITY / (2 * A * A);
}

/** Thermal mass of water in a pipe [Wh/K]. Accounts for supply+return. */
function pipeCapWh(data: PipeData): number {
  const d = data.innerDiameter / 1000;
  const A = Math.PI * (d / 2) ** 2;
  return RHO_CP * A * (data.length * 2) / 3600;
}

function valveR(kVs: number, position: number): number {
  const kVeff = Math.max(kVs * Math.min(1, Math.max(0, position)), 1e-9);
  const kVm3s = kVeff / 3600;
  return 1e5 / (kVm3s * kVm3s);
}

/**
 * Thermostat valve opening: 100% at (target − PB/2), 50% at target, 0% at (target + PB/2).
 * Centring the band at the setpoint lets the system reach a stable equilibrium AT the setpoint.
 */
export function thermostatPos(data: RadiatorData, roomTemp: number): number {
  return Math.min(1, Math.max(0, 0.5 + (data.targetTemp - roomTemp) / data.proportionalBand));
}

// ── Tree model ────────────────────────────────────────────────────────────────

interface LeafNode { kind: 'leaf'; nodeId: string; R_valve: number; }
interface TeeTreeNode { kind: 'tee'; nodeId: string; branchA: Branch; branchB: Branch; }
interface Branch {
  edgeId: string;
  R_pipe: number;
  capWh: number; // water thermal mass [Wh/K]
  downstream: LeafNode | TeeTreeNode;
}

function branchR(b: Branch): number { return b.R_pipe + nodeR(b.downstream); }

function nodeR(n: LeafNode | TeeTreeNode): number {
  if (n.kind === 'leaf') return n.R_valve;
  const Ra = branchR(n.branchA), Rb = branchR(n.branchB);
  const c = 1 / (1 / Math.sqrt(Ra) + 1 / Math.sqrt(Rb));
  return c * c;
}

function buildSubtree(
  nodeId: string,
  nodes: HydraNode[],
  edges: PipeEdgeData[],
  temps: Map<string, number>,
  valvePos: Map<string, number> | undefined,
  visited: Set<string>
): LeafNode | TeeTreeNode | null {
  if (visited.has(nodeId)) return null;
  visited.add(nodeId);
  const node = nodes.find(n => n.id === nodeId);
  if (!node) return null;

  if (node.type === 'radiator') {
    const d = node.data as RadiatorData;
    if (d.disabled) return { kind: 'leaf', nodeId, R_valve: 1e15 }; // effectively closed
    const roomTemp = temps.get(nodeId) ?? d.roomStartTemp;
    const pos = valvePos?.get(nodeId) ?? thermostatPos(d, roomTemp);
    return { kind: 'leaf', nodeId, R_valve: valveR(d.kVs, pos) };
  }
  if (node.type === 'tee') {
    const eA = edges.find(e => e.source === nodeId && e.sourceHandle === 'a');
    const eB = edges.find(e => e.source === nodeId && e.sourceHandle === 'b');
    if (!eA || !eB) return null;
    const dA = buildSubtree(eA.target, nodes, edges, temps, valvePos, visited);
    const dB = buildSubtree(eB.target, nodes, edges, temps, valvePos, visited);
    if (!dA || !dB) return null;
    const pd = (e: PipeEdgeData) => e.data as PipeData;
    return {
      kind: 'tee', nodeId,
      branchA: { edgeId: eA.id, R_pipe: pipeR(pd(eA)), capWh: pipeCapWh(pd(eA)), downstream: dA },
      branchB: { edgeId: eB.id, R_pipe: pipeR(pd(eB)), capWh: pipeCapWh(pd(eB)), downstream: dB },
    };
  }
  return null;
}

// ── Public types ──────────────────────────────────────────────────────────────

export interface RadiatorFlow {
  nodeId: string;
  flowM3h: number;
  availablePressurePa: number; // pressure available before the valve
  pressureDropPa: number;      // = availablePressurePa for terminal node
  upstreamPipeCapWh: number;   // water thermal mass upstream of this radiator
  returnTemp?: number;
  heatW?: number;              // actual heat output at current conditions
}

export interface HydraulicResult {
  radiatorFlows: RadiatorFlow[];
  edgeFlows: Map<string, number>;         // edgeId → m³/h
  edgePressureDrops: Map<string, number>; // edgeId → Pa (pipe friction only)
  nodePressures: Map<string, number>;     // nodeId → Pa available
  nodeReturnTemps: Map<string, number>;   // nodeId → °C return temperature
  totalFlowM3h: number;
  pumpPressurePa: number;
  error?: string;
}

// ── Internal traversal state ──────────────────────────────────────────────────

interface SolveState {
  edgeFlows: Map<string, number>;
  edgePressureDrops: Map<string, number>;
  nodePressures: Map<string, number>;
  radiatorFlows: RadiatorFlow[];
  supplyTemp: number;
  radiatorTemps: Map<string, number>;
  allNodes: HydraNode[];
}

function distribute(branch: Branch, availDp: number, s: SolveState, accCap: number): void {
  const R = branchR(branch);
  const Q = Math.sqrt(Math.max(0, availDp / R));
  s.edgeFlows.set(branch.edgeId, Q * 3600);
  const dpPipe = branch.R_pipe * Q * Q;
  s.edgePressureDrops.set(branch.edgeId, dpPipe);
  const dpDown = Math.max(0, availDp - dpPipe);
  s.nodePressures.set(branch.downstream.nodeId, dpDown);
  distributeNode(branch.downstream, dpDown, s, accCap + branch.capWh);
}

function distributeNode(
  node: LeafNode | TeeTreeNode,
  availDp: number,
  s: SolveState,
  accCap: number
): void {
  if (node.kind === 'leaf') {
    const Q = Math.sqrt(Math.max(0, availDp / node.R_valve));
    const flowM3h = Q * 3600;
    let returnTemp: number | undefined;
    let heatW: number | undefined;
    const radNode = s.allNodes.find(n => n.id === node.nodeId);
    if (radNode) {
      const d = radNode.data as RadiatorData;
      const roomTemp = s.radiatorTemps.get(node.nodeId) ?? d.roomStartTemp;
      const heat = computeRadiatorHeat(flowM3h, s.supplyTemp, roomTemp, d.nominalPower);
      returnTemp = heat.returnTemp;
      heatW = heat.heatW;
    }
    s.radiatorFlows.push({
      nodeId: node.nodeId,
      flowM3h,
      availablePressurePa: availDp,
      pressureDropPa: availDp,
      upstreamPipeCapWh: accCap,
      returnTemp,
      heatW,
    });
    return;
  }
  distribute(node.branchA, availDp, s, accCap);
  distribute(node.branchB, availDp, s, accCap);
}

// ── Public API ────────────────────────────────────────────────────────────────

export function solveHydraulics(
  nodes: HydraNode[],
  edges: PipeEdgeData[],
  radiatorTemps: Map<string, number>,
  options?: { supplyTemp?: number; valvePositions?: Map<string, number> }
): HydraulicResult {
  const supplyTemp = options?.supplyTemp ?? 70;

  const pump = nodes.find(n => n.type === 'pump');
  if (!pump) return empty('Keine Pumpe im Netz');

  const pumpOutEdge = edges.find(e => e.source === pump.id);
  if (!pumpOutEdge) return empty('Pumpe nicht verbunden');

  const downstream = buildSubtree(
    pumpOutEdge.target, nodes, edges, radiatorTemps,
    options?.valvePositions, new Set()
  );
  if (!downstream) return empty('Unvollständiges Rohrnetz (T-Stück ohne beide Anschlüsse?)');

  const mainPd = pumpOutEdge.data as PipeData;
  const R_main = pipeR(mainPd);
  const mainCap = pipeCapWh(mainPd);
  const R_system = R_main + nodeR(downstream);
  const pumpData = pump.data as PumpData;

  let Q_total: number, pumpPressure: number;
  if (pumpData.mode === 'constant-pressure') {
    pumpPressure = pumpData.constantPressure;
    Q_total = Math.sqrt(Math.max(0, pumpPressure / R_system));
  } else {
    Q_total = pumpData.constantFlow / 3600;
    pumpPressure = R_system * Q_total * Q_total;
  }

  const s: SolveState = {
    edgeFlows: new Map(),
    edgePressureDrops: new Map(),
    nodePressures: new Map(),
    radiatorFlows: [],
    supplyTemp,
    radiatorTemps,
    allNodes: nodes,
  };

  const dpMain = R_main * Q_total * Q_total;
  s.edgeFlows.set(pumpOutEdge.id, Q_total * 3600);
  s.edgePressureDrops.set(pumpOutEdge.id, dpMain);
  s.nodePressures.set(pump.id, pumpPressure);
  s.nodePressures.set(downstream.nodeId, Math.max(0, pumpPressure - dpMain));

  // Source-to-pump edge: display only, not part of R_system
  const sourceEdge = edges.find(e => e.target === pump.id);
  if (sourceEdge) {
    s.edgeFlows.set(sourceEdge.id, Q_total * 3600);
    s.edgePressureDrops.set(sourceEdge.id, pipeR(sourceEdge.data as PipeData) * Q_total * Q_total);
  }

  distributeNode(downstream, Math.max(0, pumpPressure - dpMain), s, mainCap);

  // Backwards pass: propagate return temperatures from leaves to root
  const nodeReturnTemps = new Map<string, number>();
  const circuitReturnTemp = computeReturnTemps(downstream, s.radiatorFlows, s.edgeFlows, nodeReturnTemps);
  if (circuitReturnTemp != null) {
    nodeReturnTemps.set(pump.id, circuitReturnTemp);
    const srcEdge = edges.find(e => e.target === pump.id);
    if (srcEdge) nodeReturnTemps.set(srcEdge.source, circuitReturnTemp);
  }

  return {
    radiatorFlows: s.radiatorFlows,
    edgeFlows: s.edgeFlows,
    edgePressureDrops: s.edgePressureDrops,
    nodePressures: s.nodePressures,
    nodeReturnTemps,
    totalFlowM3h: Q_total * 3600,
    pumpPressurePa: pumpPressure,
  };
}

/** Backwards pass: flow-weighted mixing of return temperatures from leaves up to root. */
function computeReturnTemps(
  node: LeafNode | TeeTreeNode,
  radiatorFlows: RadiatorFlow[],
  edgeFlows: Map<string, number>,
  out: Map<string, number>
): number | undefined {
  if (node.kind === 'leaf') {
    const T = radiatorFlows.find(r => r.nodeId === node.nodeId)?.returnTemp;
    if (T != null) out.set(node.nodeId, T);
    return T;
  }
  const T_a = computeReturnTemps(node.branchA.downstream, radiatorFlows, edgeFlows, out);
  const T_b = computeReturnTemps(node.branchB.downstream, radiatorFlows, edgeFlows, out);
  const Q_a = edgeFlows.get(node.branchA.edgeId) ?? 0;
  const Q_b = edgeFlows.get(node.branchB.edgeId) ?? 0;
  const Q_tot = Q_a + Q_b;
  const T_mix = Q_tot > 1e-9
    ? ((T_a ?? 0) * Q_a + (T_b ?? 0) * Q_b) / Q_tot
    : (T_a ?? T_b);
  if (T_mix != null) out.set(node.nodeId, T_mix);
  return T_mix;
}

function empty(error: string): HydraulicResult {
  return {
    radiatorFlows: [],
    edgeFlows: new Map(),
    edgePressureDrops: new Map(),
    nodePressures: new Map(),
    nodeReturnTemps: new Map(),
    totalFlowM3h: 0,
    pumpPressurePa: 0,
    error,
  };
}
