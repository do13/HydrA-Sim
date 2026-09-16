import type { HydraNode, PipeEdgeData, PipeData, RadiatorData, PumpData } from '../types';

// ── Physical constants ────────────────────────────────────────────────────────

const WATER_DENSITY = 975; // kg/m³ at ~65 °C
const LAMBDA = 0.03; // simplified fixed Darcy friction factor (turbulent, smooth pipes)

// ── Resistance formulas ───────────────────────────────────────────────────────

/** Pipe hydraulic resistance [Pa/(m³/s)²]. Length is doubled for supply+return. */
function pipeR(data: PipeData): number {
  const L = data.length * 2;
  const d = data.innerDiameter / 1000; // mm → m
  const A = Math.PI * (d / 2) ** 2;
  return LAMBDA * (L / d) * WATER_DENSITY / (2 * A * A);
}

/** Valve hydraulic resistance [Pa/(m³/s)²] for a given kVs and opening position 0–1. */
function valveR(kVs: number, position: number): number {
  const kVeff = Math.max(kVs * Math.min(1, Math.max(0, position)), 1e-9);
  const kVm3s = kVeff / 3600; // m³/h → m³/s
  return 1e5 / (kVm3s * kVm3s); // Δp = (Q/kV)² · 1 bar
}

/** Thermostat valve opening (0 = closed, 1 = fully open). */
function thermostatPos(data: RadiatorData, roomTemp: number): number {
  return Math.min(1, Math.max(0, (data.targetTemp - roomTemp) / data.proportionalBand));
}

// ── Tree model ────────────────────────────────────────────────────────────────

interface LeafNode { kind: 'leaf'; nodeId: string; R_valve: number; }
interface TeeTreeNode { kind: 'tee'; nodeId: string; branchA: Branch; branchB: Branch; }
interface Branch { edgeId: string; R_pipe: number; downstream: LeafNode | TeeTreeNode; }

/** Combined resistance of a branch from its inlet to ground [Pa/(m³/s)²]. */
function branchR(b: Branch): number {
  return b.R_pipe + nodeR(b.downstream);
}

/** Combined resistance of a tree node to ground [Pa/(m³/s)²]. */
function nodeR(n: LeafNode | TeeTreeNode): number {
  if (n.kind === 'leaf') return n.R_valve;
  const Ra = branchR(n.branchA), Rb = branchR(n.branchB);
  // Parallel combination for quadratic: 1/√R_p = 1/√Ra + 1/√Rb
  const c = 1 / (1 / Math.sqrt(Ra) + 1 / Math.sqrt(Rb));
  return c * c;
}

function buildSubtree(
  nodeId: string,
  nodes: HydraNode[],
  edges: PipeEdgeData[],
  temps: Map<string, number>,
  visited = new Set<string>()
): LeafNode | TeeTreeNode | null {
  if (visited.has(nodeId)) return null;
  visited.add(nodeId);

  const node = nodes.find(n => n.id === nodeId);
  if (!node) return null;

  if (node.type === 'radiator') {
    const d = node.data as RadiatorData;
    const roomTemp = temps.get(nodeId) ?? d.roomStartTemp;
    return { kind: 'leaf', nodeId, R_valve: valveR(d.kVs, thermostatPos(d, roomTemp)) };
  }

  if (node.type === 'tee') {
    const eA = edges.find(e => e.source === nodeId && e.sourceHandle === 'a');
    const eB = edges.find(e => e.source === nodeId && e.sourceHandle === 'b');
    if (!eA || !eB) return null;

    const dA = buildSubtree(eA.target, nodes, edges, temps, visited);
    const dB = buildSubtree(eB.target, nodes, edges, temps, visited);
    if (!dA || !dB) return null;

    return {
      kind: 'tee', nodeId,
      branchA: { edgeId: eA.id, R_pipe: pipeR(eA.data as PipeData), downstream: dA },
      branchB: { edgeId: eB.id, R_pipe: pipeR(eB.data as PipeData), downstream: dB },
    };
  }

  return null;
}

// ── Flow distribution ─────────────────────────────────────────────────────────

export interface RadiatorFlow {
  nodeId: string;
  flowM3h: number;
  pressureDropPa: number;
}

export interface HydraulicResult {
  radiatorFlows: RadiatorFlow[];
  edgeFlows: Map<string, number>; // edgeId → m³/h
  totalFlowM3h: number;
  pumpPressurePa: number;
  error?: string;
}

function distribute(
  branch: Branch,
  availDp: number,
  edgeFlows: Map<string, number>,
  radiatorFlows: RadiatorFlow[]
): void {
  const R = branchR(branch);
  const Q = Math.sqrt(Math.max(0, availDp / R)); // m³/s
  edgeFlows.set(branch.edgeId, Q * 3600);

  const dpDownstream = Math.max(0, availDp - branch.R_pipe * Q * Q);
  distributeNode(branch.downstream, dpDownstream, edgeFlows, radiatorFlows);
}

function distributeNode(
  node: LeafNode | TeeTreeNode,
  availDp: number,
  edgeFlows: Map<string, number>,
  radiatorFlows: RadiatorFlow[]
): void {
  if (node.kind === 'leaf') {
    const Q = Math.sqrt(Math.max(0, availDp / node.R_valve));
    radiatorFlows.push({ nodeId: node.nodeId, flowM3h: Q * 3600, pressureDropPa: node.R_valve * Q * Q });
    return;
  }
  distribute(node.branchA, availDp, edgeFlows, radiatorFlows);
  distribute(node.branchB, availDp, edgeFlows, radiatorFlows);
}

// ── Public API ────────────────────────────────────────────────────────────────

export function solveHydraulics(
  nodes: HydraNode[],
  edges: PipeEdgeData[],
  radiatorTemps: Map<string, number>
): HydraulicResult {
  const pump = nodes.find(n => n.type === 'pump');
  if (!pump) return { radiatorFlows: [], edgeFlows: new Map(), totalFlowM3h: 0, pumpPressurePa: 0, error: 'Keine Pumpe im Netz' };

  const pumpOutEdge = edges.find(e => e.source === pump.id);
  if (!pumpOutEdge) return { radiatorFlows: [], edgeFlows: new Map(), totalFlowM3h: 0, pumpPressurePa: 0, error: 'Pumpe nicht verbunden' };

  const downstream = buildSubtree(pumpOutEdge.target, nodes, edges, radiatorTemps);
  if (!downstream) return { radiatorFlows: [], edgeFlows: new Map(), totalFlowM3h: 0, pumpPressurePa: 0, error: 'Unvollständiges Rohrnetz (T-Stück ohne beide Anschlüsse?)' };

  const R_main = pipeR(pumpOutEdge.data as PipeData);
  const R_system = R_main + nodeR(downstream);
  const pumpData = pump.data as PumpData;

  let Q_total: number;
  let pumpPressure: number;

  if (pumpData.mode === 'constant-pressure') {
    pumpPressure = pumpData.constantPressure;
    Q_total = Math.sqrt(Math.max(0, pumpPressure / R_system));
  } else {
    Q_total = pumpData.constantFlow / 3600;
    pumpPressure = R_system * Q_total * Q_total;
  }

  const edgeFlows = new Map<string, number>();
  const radiatorFlows: RadiatorFlow[] = [];

  // Main pipe (pump → first node)
  edgeFlows.set(pumpOutEdge.id, Q_total * 3600);

  // Also annotate the edge from source to pump (same flow)
  const sourceEdge = edges.find(e => e.target === pump.id);
  if (sourceEdge) edgeFlows.set(sourceEdge.id, Q_total * 3600);

  const dpDownstream = Math.max(0, pumpPressure - R_main * Q_total * Q_total);
  distributeNode(downstream, dpDownstream, edgeFlows, radiatorFlows);

  return { radiatorFlows, edgeFlows, totalFlowM3h: Q_total * 3600, pumpPressurePa: pumpPressure };
}
