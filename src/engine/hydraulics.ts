import type { HydraNode, PipeEdgeData, PipeData, RadiatorData, PumpData, BufferData, FlowBypassData } from '../types';
import { computeRadiatorHeat } from './thermodynamics';

// ── Physical constants ────────────────────────────────────────────────────────

const WATER_DENSITY = 975; // kg/m³ at ~65 °C
const LAMBDA = 0.03; // fixed Darcy friction factor (turbulent, smooth pipes)
const RHO_CP = 975 * 4180; // J/(m³·K)

// ── Pump characteristic curve ────────────────────────────────────────────────

/**
 * Physical pump maximum delivery head at a given flow (quadratic curve + power limit).
 * Independent of operating mode – usable as envelope for any mode.
 */
export function pumpPhysicalMaxHead(maxHead_m: number, maxPower_W: number, flowM3h: number): number {
  const p_max_Pa = maxHead_m * 10000;
  const Q_m3s = flowM3h / 3600;
  const Q_rated_m3s = maxPower_W / p_max_Pa;
  const quadraticHead = p_max_Pa * Math.max(0, 1 - Math.pow(Q_m3s / Q_rated_m3s, 2));
  const powerLimitHead = flowM3h > 0.0001 ? (maxPower_W / Q_m3s) : p_max_Pa;
  return Math.min(quadraticHead, powerLimitHead);
}

function pumpCurveDeliveryHead(pumpData: PumpData, flowM3h: number): number {
  if (pumpData.mode !== 'efficiency-curve') return 0;
  return pumpPhysicalMaxHead(pumpData.maxHead, pumpData.maxPower, flowM3h);
}

// ── Pump operating point solvers ─────────────────────────────────────────────

/** Efficiency-curve mode: iterative fixpoint to find curve ∩ system intersection. */
function solvePumpOperatingPoint(pumpData: PumpData, R_system: number): { Q_m3s: number; pumpPressure: number } {
  const p_max_Pa = pumpData.maxHead * 10000;
  const Q_rated_m3s = pumpData.maxPower / p_max_Pa;
  let Q = Q_rated_m3s;
  for (let iter = 0; iter < 50; iter++) {
    const p_available = pumpCurveDeliveryHead(pumpData, Q * 3600);
    const Q_new = Math.sqrt(Math.max(0, p_available / R_system));
    if (Math.abs(Q_new - Q) < Math.max(1e-10, 1e-6 * Q)) return { Q_m3s: Q_new, pumpPressure: p_available };
    Q = Q_new;
  }
  return { Q_m3s: Q, pumpPressure: pumpCurveDeliveryHead(pumpData, Q * 3600) };
}

/**
 * Proportionaldruck: Δp = p_max × (0.5 + 0.5 × min(Q/Q_design, 1))
 * Optionally limited by the physical pump curve (when maxHead/maxPower are set).
 * Iterative solution since Δp depends on Q which depends on Δp.
 */
export function solvePropPressureOperatingPoint(
  maxHead_Pa: number,
  Q_design_m3s: number,
  R_system: number,
  envelopeMaxHead_m = 0,
  envelopeMaxPower_W = 0
): { Q_m3s: number; pumpPressure: number } {
  const useEnvelope = envelopeMaxHead_m > 0 && envelopeMaxPower_W > 0;
  let Q = Math.min(Q_design_m3s * 0.5, Math.sqrt(maxHead_Pa / Math.max(1, R_system)));
  for (let iter = 0; iter < 60; iter++) {
    const qRatio = Math.min(1, Q / Math.max(1e-9, Q_design_m3s));
    const Dp_set = maxHead_Pa * (0.5 + 0.5 * qRatio);
    const Dp_env = useEnvelope ? pumpPhysicalMaxHead(envelopeMaxHead_m, envelopeMaxPower_W, Q * 3600) : Infinity;
    const Dp = Math.min(Dp_set, Dp_env);
    const Q_new = Math.sqrt(Math.max(0, Dp / R_system));
    if (Math.abs(Q_new - Q) < 1e-9) { Q = Q_new; break; }
    Q = 0.5 * Q + 0.5 * Q_new;
  }
  const qRatio = Math.min(1, Q / Math.max(1e-9, Q_design_m3s));
  const Dp_set = maxHead_Pa * (0.5 + 0.5 * qRatio);
  const Dp_env = useEnvelope ? pumpPhysicalMaxHead(envelopeMaxHead_m, envelopeMaxPower_W, Q * 3600) : Infinity;
  return { Q_m3s: Q, pumpPressure: Math.min(Dp_set, Dp_env) };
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
  if (node.type === 'flow-bypass') {
    const d = node.data as FlowBypassData;
    const pos = valvePos?.get(nodeId) ?? 0;
    return { kind: 'leaf', nodeId, R_valve: valveR(d.kVs, pos) };
  }
  if (node.type === 'tee') {
    const teeData = node.data as any;
    // Skip edges whose target is a buffer node – those are return/primary-side pipes
    // drawn for visual clarity only and must not affect supply-side resistance calculation.
    const outEdges = edges.filter(e => {
      if (e.source !== nodeId) return false;
      const target = nodes.find(n => n.id === e.target);
      return target?.type !== 'buffer' && target?.type !== 'buffer-source';
    });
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
  // buffer (series-return): pass-through inline element, minimal resistance
  if (node.type === 'buffer' && (node.data as BufferData).topology === 'series-return') {
    const outEdges = edges.filter(e => e.source === nodeId);
    const branches: Branch[] = [];
    for (const e of outEdges) {
      const d = buildSubtree(e.target, nodes, edges, temps, valvePos, visited);
      if (d) {
        const pd = e.data as PipeData;
        branches.push({ edgeId: e.id, R_pipe: pipeR(pd), capWh: pipeCapWh(pd), downstream: d });
      }
    }
    // Treat as junction with zero zeta (pass-through)
    return { kind: 'junction', nodeId, zetaValue: 0, branches };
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
    // Only compute heat/return for actual radiator nodes; bypasses pass water through
    const leafNode = s.allNodes.find(n => n.id === node.nodeId);
    if (leafNode?.type === 'radiator') {
      const d = leafNode.data as RadiatorData;
      const roomTemp = s.radiatorTemps.get(node.nodeId) ?? d.roomStartTemp;
      const heat = computeRadiatorHeat(flowM3h, s.supplyTemp, roomTemp, d.nominalPower);
      returnTemp = heat.returnTemp;
      heatW = heat.heatW;
    }
    returnTemp ??= s.supplyTemp; // bypass / unknown: adiabatic pass-through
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
  options?: {
    supplyTemp?: number;
    valvePositions?: Map<string, number>;
    generatorFlow?: number; // m³/h – used when heat-generator acts as circuit pump
  }
): HydraulicResult {
  const supplyTemp = options?.supplyTemp ?? 70;

  // Identify heat-generator and parallel buffer for primary circuit filtering
  const generatorNode = nodes.find(n => n.type === 'heat-generator');
  const parallelBuffer = nodes.find(n => n.type === 'buffer' && (n.data as BufferData).topology === 'parallel');

  // Filter primary circuit edges (generator ↔ parallel buffer)
  const workEdges = (generatorNode && parallelBuffer)
    ? edges.filter(e =>
        !((e.source === generatorNode.id && e.target === parallelBuffer.id) ||
          (e.source === parallelBuffer.id && e.target === generatorNode.id))
      )
    : edges;

  // Determine pump root: prefer explicit pump, fall back to heat-generator
  const pump = nodes.find(n => n.type === 'pump');
  const pumpRoot = pump ?? generatorNode ?? null;
  if (!pumpRoot) return empty('Keine Pumpe im Netz');

  const pumpOutEdge = workEdges.find(e => e.source === pumpRoot.id);
  if (!pumpOutEdge) return empty('Pumpe nicht verbunden');

  const downstream = buildSubtree(
    pumpOutEdge.target, nodes, workEdges, radiatorTemps,
    options?.valvePositions, new Set()
  );
  if (!downstream) return empty('Unvollständiges Rohrnetz (Junction ohne Abgänge?)');

  const mainPd = pumpOutEdge.data as PipeData;
  const R_main = pipeR(mainPd);
  const mainCap = pipeCapWh(mainPd);
  const R_system = R_main + nodeR(downstream);

  let Q_total: number, pumpPressure: number;
  if (pump) {
    const pd = pump.data as PumpData;
    const envelopeEnabled = !!(pd.applyCurveLimit);
    if (pd.mode === 'constant-pressure') {
      const desiredP = pd.constantPressure;
      Q_total = Math.sqrt(Math.max(0, desiredP / R_system));
      if (envelopeEnabled) {
        const envP = pumpPhysicalMaxHead(pd.maxHead, pd.maxPower, Q_total * 3600);
        if (envP < desiredP) {
          const op = solvePumpOperatingPoint(pd, R_system);
          Q_total = op.Q_m3s; pumpPressure = op.pumpPressure;
        } else { pumpPressure = desiredP; }
      } else { pumpPressure = desiredP; }
    } else if (pd.mode === 'constant-flow') {
      Q_total = pd.constantFlow / 3600;
      const desiredP = R_system * Q_total * Q_total;
      if (envelopeEnabled) {
        const envP = pumpPhysicalMaxHead(pd.maxHead, pd.maxPower, pd.constantFlow);
        if (envP < desiredP) {
          const op = solvePumpOperatingPoint(pd, R_system);
          Q_total = op.Q_m3s; pumpPressure = op.pumpPressure;
        } else { pumpPressure = desiredP; }
      } else { pumpPressure = desiredP; }
    } else if (pd.mode === 'proportional-pressure') {
      const maxP = pd.maxHead * 10000;
      const Q_design = pd.constantFlow / 3600;
      const op = solvePropPressureOperatingPoint(
        maxP, Q_design, R_system,
        envelopeEnabled ? pd.maxHead : 0,
        envelopeEnabled ? pd.maxPower : 0
      );
      Q_total = op.Q_m3s; pumpPressure = op.pumpPressure;
    } else {
      // efficiency-curve: curve IS the operating mode
      const result = solvePumpOperatingPoint(pd, R_system);
      Q_total = result.Q_m3s; pumpPressure = result.pumpPressure;
    }
  } else {
    // heat-generator as pump
    const gd = generatorNode?.data as any;
    const pumpMode = gd?.pumpMode as string | undefined;
    if (pumpMode === 'constant-pressure') {
      const pressurePa = (gd?.pumpConstantPressure as number) ?? (gd?.pumpMaxHead as number ?? 3) * 10000;
      pumpPressure = pressurePa;
      Q_total = Math.sqrt(Math.max(0, pumpPressure / R_system));
      if (gd?.pumpApplyCurveLimit && gd?.pumpMaxHead && gd?.pumpMaxPower) {
        const envP = pumpPhysicalMaxHead(gd.pumpMaxHead as number, gd.pumpMaxPower as number, Q_total * 3600);
        if (envP < pressurePa) {
          Q_total = Math.sqrt(Math.max(0, envP / R_system));
          pumpPressure = envP;
        }
      }
    } else if (pumpMode === 'proportional-pressure') {
      const maxP = ((gd?.pumpMaxHead as number) ?? 3) * 10000;
      const Q_design = ((gd?.pumpMaxFlow as number) ?? 1) / 3600;
      const op = solvePropPressureOperatingPoint(
        maxP, Q_design, R_system,
        gd?.pumpApplyCurveLimit ? (gd.pumpMaxHead as number) : 0,
        gd?.pumpApplyCurveLimit ? (gd.pumpMaxPower as number) : 0
      );
      Q_total = op.Q_m3s; pumpPressure = op.pumpPressure;
    } else {
      const genDefaultFlow = (gd?.pumpConstantFlow as number) ?? 0.5;
      Q_total = (options?.generatorFlow ?? genDefaultFlow) / 3600;
      pumpPressure = R_system * Q_total * Q_total;
    }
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
  s.nodePressures.set(pumpRoot.id, pumpPressure);
  s.nodePressures.set(downstream.nodeId, Math.max(0, pumpPressure - dpMain));

  // Source-to-pump edge: display only, not part of R_system
  const sourceEdge = workEdges.find(e => e.target === pumpRoot.id);
  if (sourceEdge) {
    s.edgeFlows.set(sourceEdge.id, Q_total * 3600);
    s.edgePressureDrops.set(sourceEdge.id, pipeR(sourceEdge.data as PipeData) * Q_total * Q_total);
  }

  distributeNode(downstream, Math.max(0, pumpPressure - dpMain), s, mainCap);

  // Backwards pass: propagate return temperatures from leaves to root
  const nodeReturnTemps = new Map<string, number>();
  const circuitReturnTemp = computeReturnTemps(downstream, s.radiatorFlows, s.edgeFlows, nodeReturnTemps);
  if (circuitReturnTemp != null) {
    nodeReturnTemps.set(pumpRoot.id, circuitReturnTemp);
    const srcEdge = workEdges.find(e => e.target === pumpRoot.id);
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
