import type { HydraNode, PipeEdgeData, PipeData, RadiatorData, PumpData } from '../types';
import { computeRadiatorHeat } from './thermodynamics';

// ── Physical constants ────────────────────────────────────────────────────────

const WATER_DENSITY = 975; // kg/m³ at ~65 °C
const LAMBDA = 0.03; // fixed Darcy friction factor (turbulent, smooth pipes)
const RHO_CP = 975 * 4180; // J/(m³·K)

// ── Pump characteristic curve ────────────────────────────────────────────────

/**
 * Calculate pump delivery head for efficiency-curve mode.
 * Combines quadratic pump curve with power limit constraint.
 *
 * At Q=0: Δp = p_max (zero-flow head, max possible delivery)
 * At higher Q: Δp follows quadratic curve Δp = p_max·(1-(Q/Q_rated)²)
 * Power constraint: P_hydraulic = Δp·Q ≤ P_max → Δp ≤ P_max/Q
 *
 * Example: 40W pump with 6m max head
 *   - p_max ≈ 60,000 Pa (6m ≈ 0.6 bar)
 *   - Q_rated = P_max / p_max ≈ 0.00067 m³/s ≈ 2.4 l/min ≈ 0.144 m³/h
 *   - At 1.5 m³/h (25× rated): power limit forces Δp ≈ 26,700 Pa ≈ 2.67 bar ≈ 2.7 m head
 */
function pumpCurveDeliveryHead(pumpData: PumpData, flowM3h: number): number {
  if (pumpData.mode !== 'efficiency-curve') return 0;

  const p_max_Pa = pumpData.maxHead * 10000; // 1 m water column ≈ 10,000 Pa
  const Q_m3s = flowM3h / 3600; // convert m³/h to m³/s

  // Rated flow at max power and max head: Q_rated = P_max / p_max
  const Q_rated_m3s = pumpData.maxPower / p_max_Pa; // maxPower [W] = [Pa·m³/s]

  // Quadratic pump curve (typical for centrifugal pumps):
  // Δp = p_max · (1 - (Q / Q_rated)²)
  // This curve naturally transitions from p_max at Q=0 to 0 at Q=Q_rated·√2
  const quadraticHead = p_max_Pa * Math.max(0, 1 - Math.pow(Q_m3s / Q_rated_m3s, 2));

  // Power limit constraint: P_hydr = Δp·Q ≤ P_max
  // Rearranged: Δp ≤ P_max / Q
  // Avoid division by zero for very small flows
  const powerLimitHead = flowM3h > 0.0001 ? (pumpData.maxPower / Q_m3s) : p_max_Pa;

  // The effective head is the minimum of both constraints
  // (the pump can only deliver what the curve and power limit allow)
  return Math.min(quadraticHead, powerLimitHead);
}

// ── Pump operating point solver ──────────────────────────────────────────────

/**
 * Solve operating point for efficiency-curve mode using fixpoint iteration.
 * The pump curve Δp = f(Q) must intersect with the system curve Q = √(Δp/R).
 *
 * Iteration: Q_new = √(f(Q_old) / R_system)
 * This converges to the equilibrium where pump and system match.
 */
function solvePumpOperatingPoint(pumpData: PumpData, R_system: number): { Q_m3s: number; pumpPressure: number } {
  const p_max_Pa = pumpData.maxHead * 10000;
  const Q_rated_m3s = pumpData.maxPower / p_max_Pa;

  let Q = Q_rated_m3s; // initial guess [m³/s]

  // Fixpoint iteration: Q_new = √(pumpCurveDeliveryHead(Q) / R_system)
  for (let iter = 0; iter < 50; iter++) {
    const p_available = pumpCurveDeliveryHead(pumpData, Q * 3600); // convert to m³/h
    const Q_new = Math.sqrt(Math.max(0, p_available / R_system));

    // Check convergence (relative tolerance)
    if (Math.abs(Q_new - Q) < Math.max(1e-10, 1e-6 * Q)) {
      return { Q_m3s: Q_new, pumpPressure: p_available };
    }

    Q = Q_new;
  }

  // Return best estimate after max iterations
  const finalP = pumpCurveDeliveryHead(pumpData, Q * 3600);
  return { Q_m3s: Q, pumpPressure: finalP };
}

// ── Resistance / capacity formulas ────────────────────────────────────────────


function pipeR(data: PipeData): number {
  const L = data.length * 2; // supply + return
  const d = data.innerDiameter / 1000;
  const A = Math.PI * (d / 2) ** 2;
  const zeta = data.zetaValue ?? 0; // local resistance coefficient
  // Δp = (λ·L/D + ζ) · (ρ/2) · v² → R = (λ·L/D + ζ) · ρ / (2A²)
  return (LAMBDA * (L / d) + zeta) * WATER_DENSITY / (2 * A * A);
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
interface JunctionNode { kind: 'junction'; nodeId: string; zetaValue: number; branches: Branch[]; }
interface Branch {
  edgeId: string;
  R_pipe: number;
  capWh: number; // water thermal mass [Wh/K]
  downstream: LeafNode | JunctionNode;
}

function branchR(b: Branch): number { return b.R_pipe + nodeR(b.downstream); }

function nodeR(n: LeafNode | JunctionNode): number {
  if (n.kind === 'leaf') return n.R_valve;
  if (n.branches.length === 0) return 1e30; // dead end
  // Parallel: 1/√R_total = Σ(1/√R_i)
  const c = 1 / n.branches.reduce((sum, b) => sum + 1 / Math.sqrt(branchR(b)), 0);
  const R_parallel = c * c;
  // Add junction's own zeta-value contribution: R_zeta = ζ · ρ / (2A²)
  // Using a mean pipe area estimate for the junction
  const R_zeta = n.zetaValue > 0 ? n.zetaValue * WATER_DENSITY / 1000 : 0;
  return R_parallel + R_zeta;
}

function buildSubtree(
  nodeId: string,
  nodes: HydraNode[],
  edges: PipeEdgeData[],
  temps: Map<string, number>,
  valvePos: Map<string, number> | undefined,
  visited: Set<string>
): LeafNode | JunctionNode | null {
  if (visited.has(nodeId)) return null;
  visited.add(nodeId);
  const node = nodes.find(n => n.id === nodeId);
  if (!node) return null;

  if (node.type === 'radiator') {
    const d = node.data as RadiatorData;
    if (d.disabled) return { kind: 'leaf', nodeId, R_valve: 1e15 };
    const roomTemp = temps.get(nodeId) ?? d.roomStartTemp;
    const pos = valvePos?.get(nodeId) ?? thermostatPos(d, roomTemp);
    return { kind: 'leaf', nodeId, R_valve: valveR(d.kVs, pos) };
  }
  if (node.type === 'tee') {
    const teeData = node.data as any;
    const outEdges = edges.filter(e => e.source === nodeId);
    const branches: Branch[] = [];
    for (const e of outEdges) {
      const d = buildSubtree(e.target, nodes, edges, temps, valvePos, visited);
      if (d) {
        const pd = e.data as PipeData;
        branches.push({ edgeId: e.id, R_pipe: pipeR(pd), capWh: pipeCapWh(pd), downstream: d });
      }
    }
    return { kind: 'junction', nodeId, zetaValue: teeData.zetaValue ?? 0, branches };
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
  node: LeafNode | JunctionNode,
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
  for (const branch of node.branches) {
    distribute(branch, availDp, s, accCap);
  }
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
  if (!downstream) return empty('Unvollständiges Rohrnetz (Junction ohne Abgänge?)');

  const mainPd = pumpOutEdge.data as PipeData;
  const R_main = pipeR(mainPd);
  const mainCap = pipeCapWh(mainPd);
  const R_system = R_main + nodeR(downstream);
  const pumpData = pump.data as PumpData;

  let Q_total: number, pumpPressure: number;
  if (pumpData.mode === 'constant-pressure') {
    pumpPressure = pumpData.constantPressure;
    Q_total = Math.sqrt(Math.max(0, pumpPressure / R_system));
  } else if (pumpData.mode === 'constant-flow') {
    Q_total = pumpData.constantFlow / 3600;
    pumpPressure = R_system * Q_total * Q_total;
  } else {
    // efficiency-curve mode: solve operating point with pump characteristic curve
    const result = solvePumpOperatingPoint(pumpData, R_system);
    Q_total = result.Q_m3s;
    pumpPressure = result.pumpPressure;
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
  node: LeafNode | JunctionNode,
  radiatorFlows: RadiatorFlow[],
  edgeFlows: Map<string, number>,
  out: Map<string, number>
): number | undefined {
  if (node.kind === 'leaf') {
    const T = radiatorFlows.find(r => r.nodeId === node.nodeId)?.returnTemp;
    if (T != null) out.set(node.nodeId, T);
    return T;
  }
  let totalQ = 0, weightedSum = 0;
  for (const branch of node.branches) {
    const T = computeReturnTemps(branch.downstream, radiatorFlows, edgeFlows, out);
    const Q = edgeFlows.get(branch.edgeId) ?? 0;
    if (T != null) { weightedSum += T * Q; totalQ += Q; }
  }
  const T_mix = totalQ > 1e-9 ? weightedSum / totalQ : node.branches[0] ? computeReturnTemps(node.branches[0].downstream, radiatorFlows, edgeFlows, new Map()) : undefined;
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
