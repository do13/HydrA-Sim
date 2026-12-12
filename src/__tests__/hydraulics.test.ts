import { describe, it, expect } from 'vitest';
import { solveHydraulics, pumpPhysicalMaxHead, solvePropPressureOperatingPoint } from '../engine/hydraulics';
import type { HydraNode, PipeEdgeData } from '../types';
import { createDefaultNode } from '../types';

// ── Helpers ──────────────────────────────────────────────────────────────────

function makeSimpleCircuit(pumpOverrides: Record<string, unknown> = {}) {
  const source = createDefaultNode('source', { x: 0, y: 0 });
  source.id = 'src';

  const pump = createDefaultNode('pump', { x: 100, y: 0 });
  pump.id = 'pump';
  Object.assign(pump.data, pumpOverrides);

  const rad = createDefaultNode('radiator', { x: 300, y: 0 });
  rad.id = 'rad';
  (rad.data as any).kVs = 0.4;
  (rad.data as any).nominalPower = 1500;
  (rad.data as any).roomStartTemp = 20;

  const edges: PipeEdgeData[] = [
    { id: 'e1', source: 'src', target: 'pump', type: 'pipe', data: { innerDiameter: 15, length: 2 } } as any,
    { id: 'e2', source: 'pump', target: 'rad', type: 'pipe', data: { innerDiameter: 15, length: 5 } } as any,
  ];

  return { nodes: [source, pump, rad] as HydraNode[], edges };
}

function makeTwoRadiatorCircuit() {
  const source = createDefaultNode('source', { x: 0, y: 0 });
  source.id = 'src';
  const pump = createDefaultNode('pump', { x: 100, y: 0 });
  pump.id = 'pump';
  (pump.data as any).mode = 'constant-pressure';
  (pump.data as any).constantPressure = 10000;

  const tee = createDefaultNode('tee', { x: 200, y: 0 });
  tee.id = 'tee';

  const rad1 = createDefaultNode('radiator', { x: 350, y: -50 });
  rad1.id = 'rad1';
  (rad1.data as any).kVs = 0.4;

  const rad2 = createDefaultNode('radiator', { x: 350, y: 50 });
  rad2.id = 'rad2';
  (rad2.data as any).kVs = 0.4;

  const edges: PipeEdgeData[] = [
    { id: 'e1', source: 'src', target: 'pump', type: 'pipe', data: { innerDiameter: 20, length: 1 } } as any,
    { id: 'e2', source: 'pump', target: 'tee', type: 'pipe', data: { innerDiameter: 20, length: 3 } } as any,
    { id: 'e3', source: 'tee', target: 'rad1', type: 'pipe', data: { innerDiameter: 15, length: 4 } } as any,
    { id: 'e4', source: 'tee', target: 'rad2', type: 'pipe', data: { innerDiameter: 15, length: 4 } } as any,
  ];

  return { nodes: [source, pump, tee, rad1, rad2] as HydraNode[], edges };
}

// ── pumpPhysicalMaxHead ───────────────────────────────────────────────────────

describe('pumpPhysicalMaxHead', () => {
  it('returns maxHead at zero flow', () => {
    const p = pumpPhysicalMaxHead(6, 40, 0);
    expect(p).toBeCloseTo(60000, -2); // 6m ≈ 60,000 Pa
  });

  it('drops with quadratic curve as flow increases', () => {
    const p0 = pumpPhysicalMaxHead(6, 40, 0);
    const p1 = pumpPhysicalMaxHead(6, 40, 0.1);
    const p2 = pumpPhysicalMaxHead(6, 40, 0.14);
    expect(p1).toBeLessThan(p0);
    expect(p2).toBeLessThan(p1);
  });

  it('applies power limit at high flow (P ≤ maxPower)', () => {
    // At very high flow the power limit (P_max/Q) kicks in
    const flowM3h = 0.5; // well above rated flow for 40W/6m pump
    const p = pumpPhysicalMaxHead(6, 40, flowM3h);
    const hydraulicPower = p * (flowM3h / 3600);
    expect(hydraulicPower).toBeLessThanOrEqual(41); // ≤ 40W + tiny tolerance
  });
});

// ── Proportionaldruck ─────────────────────────────────────────────────────────

describe('Proportionaldruck (proportional-pressure mode)', () => {
  it('pressure is between p_max/2 and p_max for all system resistances', () => {
    const maxHead_Pa = 60000;
    const Q_design = 0.5 / 3600;
    for (const R of [1e6, 1e8, 1e10, 1e12]) {
      const { pumpPressure } = solvePropPressureOperatingPoint(maxHead_Pa, Q_design, R);
      expect(pumpPressure).toBeGreaterThanOrEqual(maxHead_Pa * 0.5 - 1);
      expect(pumpPressure).toBeLessThanOrEqual(maxHead_Pa + 1);
    }
  });

  it('delivers full max head at design flow', () => {
    // R_system chosen so that Q = Q_design → pressure = maxHead
    const Q_design = 0.5 / 3600;
    const maxHead_Pa = 60000;
    // System must be: Q_design = √(maxHead_Pa / R) → R = maxHead_Pa / Q_design²
    const R_system = maxHead_Pa / (Q_design * Q_design);
    const { Q_m3s, pumpPressure } = solvePropPressureOperatingPoint(maxHead_Pa, Q_design, R_system);
    expect(Q_m3s).toBeCloseTo(Q_design, 6);
    expect(pumpPressure).toBeCloseTo(maxHead_Pa, -2);
  });

  it('is integrated in solveHydraulics for pump node', () => {
    const { nodes, edges } = makeSimpleCircuit({
      mode: 'proportional-pressure',
      maxHead: 4,    // 40 kPa max head
      maxPower: 200,
      constantFlow: 0.6, // design flow
    });
    const result = solveHydraulics(nodes, edges, new Map(), { supplyTemp: 60 });
    expect(result.error).toBeUndefined();
    expect(result.totalFlowM3h).toBeGreaterThan(0);
    // Pressure must be between p_max/2 and p_max
    expect(result.pumpPressurePa).toBeGreaterThanOrEqual(18000); // > 40kPa/2 - margin
    expect(result.pumpPressurePa).toBeLessThanOrEqual(42000);
  });
});

// ── Envelope (applyCurveLimit) ────────────────────────────────────────────────

describe('Pump curve envelope (applyCurveLimit)', () => {
  it('constant-pressure mode without envelope: delivers full set pressure', () => {
    const { nodes, edges } = makeSimpleCircuit({
      mode: 'constant-pressure',
      constantPressure: 5000,
      maxHead: 6,
      maxPower: 40,
      applyCurveLimit: false,
    });
    const result = solveHydraulics(nodes, edges, new Map(), { supplyTemp: 60 });
    expect(result.pumpPressurePa).toBeCloseTo(5000, 0);
  });

  it('constant-pressure mode with envelope: limited when curve cannot provide set pressure', () => {
    // Set a very high desired pressure (100 kPa) but pump can only do 60 kPa max
    const { nodes, edges } = makeSimpleCircuit({
      mode: 'constant-pressure',
      constantPressure: 100000, // 100 kPa (unreachable for 6m/40W pump)
      maxHead: 6,
      maxPower: 40,
      applyCurveLimit: true,
    });
    const result = solveHydraulics(nodes, edges, new Map(), { supplyTemp: 60 });
    expect(result.pumpPressurePa).toBeLessThan(65000); // capped by 6m curve
  });

  it('envelope does not limit when within curve', () => {
    // Low desired pressure (2 kPa) is well within the 6m/40W pump's capability
    const { nodes, edges } = makeSimpleCircuit({
      mode: 'constant-pressure',
      constantPressure: 2000,
      maxHead: 6,
      maxPower: 40,
      applyCurveLimit: true,
    });
    const result = solveHydraulics(nodes, edges, new Map(), { supplyTemp: 60 });
    expect(result.pumpPressurePa).toBeCloseTo(2000, -1);
  });
});

// ── NaN bug: bypass valve in circuit ─────────────────────────────────────────

describe('Bypass valve in hydraulic circuit – no NaN', () => {
  it('bypass at position 0 has negligible flow and no NaN', () => {
    const source = createDefaultNode('source', { x: 0, y: 0 });
    source.id = 'src';
    const pump = createDefaultNode('pump', { x: 100, y: 0 });
    pump.id = 'pump';
    (pump.data as any).mode = 'constant-pressure';
    (pump.data as any).constantPressure = 10000;

    const tee = createDefaultNode('tee', { x: 200, y: 0 });
    tee.id = 'tee';

    const rad = createDefaultNode('radiator', { x: 350, y: -50 });
    rad.id = 'rad';
    (rad.data as any).kVs = 0.4;

    const bypass = createDefaultNode('flow-bypass', { x: 350, y: 50 });
    bypass.id = 'bypass';
    (bypass.data as any).minFlow = 0.3;
    (bypass.data as any).kVs = 1.0;
    (bypass.data as any).proportionalBand = 0.1;

    const edges: PipeEdgeData[] = [
      { id: 'e1', source: 'src', target: 'pump', type: 'pipe', data: { innerDiameter: 20, length: 1 } } as any,
      { id: 'e2', source: 'pump', target: 'tee', type: 'pipe', data: { innerDiameter: 20, length: 3 } } as any,
      { id: 'e3', source: 'tee', target: 'rad', type: 'pipe', data: { innerDiameter: 15, length: 4 } } as any,
      { id: 'e4', source: 'tee', target: 'bypass', type: 'pipe', data: { innerDiameter: 15, length: 1 } } as any,
    ];

    const nodes = [source, pump, tee, rad, bypass] as HydraNode[];
    const valvePositions = new Map([['bypass', 0]]); // fully closed

    const result = solveHydraulics(nodes, edges, new Map([['rad', 20]]), {
      supplyTemp: 60,
      valvePositions,
    });

    expect(result.error).toBeUndefined();
    // No NaN anywhere
    result.radiatorFlows.forEach(f => {
      expect(isNaN(f.flowM3h)).toBe(false);
      expect(isNaN(f.returnTemp ?? 0)).toBe(false);
    });
    expect(isNaN(result.totalFlowM3h)).toBe(false);
    expect(isNaN(result.pumpPressurePa)).toBe(false);

    // Closed bypass gets negligible flow
    const bypassFlow = result.radiatorFlows.find(f => f.nodeId === 'bypass');
    expect(bypassFlow?.flowM3h ?? 0).toBeLessThan(0.001);
  });

  it('open bypass increases total circuit flow', () => {
    const source = createDefaultNode('source', { x: 0, y: 0 });
    source.id = 'src';
    const pump = createDefaultNode('pump', { x: 100, y: 0 });
    pump.id = 'pump';
    (pump.data as any).mode = 'constant-pressure';
    (pump.data as any).constantPressure = 10000;
    const tee = createDefaultNode('tee', { x: 200, y: 0 });
    tee.id = 'tee';
    const rad = createDefaultNode('radiator', { x: 350, y: -50 });
    rad.id = 'rad';
    (rad.data as any).kVs = 0.4;
    const bypass = createDefaultNode('flow-bypass', { x: 350, y: 50 });
    bypass.id = 'bypass';
    (bypass.data as any).kVs = 1.0;
    const edges: PipeEdgeData[] = [
      { id: 'e1', source: 'src', target: 'pump', type: 'pipe', data: { innerDiameter: 20, length: 1 } } as any,
      { id: 'e2', source: 'pump', target: 'tee', type: 'pipe', data: { innerDiameter: 20, length: 3 } } as any,
      { id: 'e3', source: 'tee', target: 'rad', type: 'pipe', data: { innerDiameter: 15, length: 4 } } as any,
      { id: 'e4', source: 'tee', target: 'bypass', type: 'pipe', data: { innerDiameter: 15, length: 1 } } as any,
    ];
    const nodes = [source, pump, tee, rad, bypass] as HydraNode[];

    const closedResult = solveHydraulics(nodes, edges, new Map([['rad', 20]]), {
      supplyTemp: 60, valvePositions: new Map([['bypass', 0]]),
    });
    const openResult = solveHydraulics(nodes, edges, new Map([['rad', 20]]), {
      supplyTemp: 60, valvePositions: new Map([['bypass', 1]]),
    });

    expect(openResult.totalFlowM3h).toBeGreaterThan(closedResult.totalFlowM3h);
  });

  it('closing a radiator valve does not affect bypass valve return temp (no NaN)', () => {
    const { nodes, edges } = makeTwoRadiatorCircuit();
    // Close first radiator valve fully
    const valvePositions = new Map([
      ['rad1', 0],  // fully closed
      ['rad2', 1],  // fully open
    ]);
    const result = solveHydraulics(nodes, edges, new Map([['rad1', 20], ['rad2', 20]]), {
      supplyTemp: 60,
      valvePositions,
    });
    result.radiatorFlows.forEach(f => {
      expect(isNaN(f.flowM3h)).toBe(false);
      expect(isNaN(f.returnTemp ?? 0)).toBe(false);
    });
    // Closed rad1 should have near-zero flow; rad2 should have substantial flow
    const f1 = result.radiatorFlows.find(f => f.nodeId === 'rad1');
    const f2 = result.radiatorFlows.find(f => f.nodeId === 'rad2');
    expect(f1?.flowM3h ?? 1).toBeLessThan(0.001);
    expect(f2?.flowM3h ?? 0).toBeGreaterThan(0.1);
  });
});

// ── Heat-generator as pump ────────────────────────────────────────────────────

describe('Heat-generator as circuit pump (no separate pump node)', () => {
  it('drives circuit using pumpConstantFlow', () => {
    const gen = createDefaultNode('heat-generator', { x: 0, y: 0 });
    gen.id = 'gen';
    (gen.data as any).pumpMode = 'constant';
    (gen.data as any).pumpConstantFlow = 0.5;
    // ohne Kennlinienbegrenzung: der Volumenstrom wird unabhängig vom Druck erzwungen
    (gen.data as any).pumpApplyCurveLimit = false;

    const rad = createDefaultNode('radiator', { x: 200, y: 0 });
    rad.id = 'rad';
    (rad.data as any).kVs = 0.5;

    const edges: PipeEdgeData[] = [
      { id: 'e1', source: 'gen', target: 'rad', type: 'pipe', data: { innerDiameter: 15, length: 5 } } as any,
    ];

    const result = solveHydraulics([gen, rad] as HydraNode[], edges, new Map([['rad', 20]]), {
      supplyTemp: 60,
    });
    expect(result.error).toBeUndefined();
    expect(result.totalFlowM3h).toBeCloseTo(0.5, 2);
  });

  it('proportional-pressure mode adjusts flow based on system resistance', () => {
    const gen = createDefaultNode('heat-generator', { x: 0, y: 0 });
    gen.id = 'gen';
    (gen.data as any).pumpMode = 'proportional-pressure';
    (gen.data as any).pumpMaxHead = 3;    // 30 kPa
    (gen.data as any).pumpMaxFlow = 0.8;  // design flow

    const rad = createDefaultNode('radiator', { x: 200, y: 0 });
    rad.id = 'rad';
    (rad.data as any).kVs = 0.5;

    const edges: PipeEdgeData[] = [
      { id: 'e1', source: 'gen', target: 'rad', type: 'pipe', data: { innerDiameter: 15, length: 5 } } as any,
    ];

    const result = solveHydraulics([gen, rad] as HydraNode[], edges, new Map([['rad', 20]]), {
      supplyTemp: 60,
    });
    expect(result.error).toBeUndefined();
    expect(result.totalFlowM3h).toBeGreaterThan(0);
    // Pressure between half-max and max
    expect(result.pumpPressurePa).toBeGreaterThan(10000);
    expect(result.pumpPressurePa).toBeLessThanOrEqual(32000);
  });
});

// ── Phase 15: VL/RL-Rollen im Widerstand ─────────────────────────────────────

describe('VL/RL-Rollen (Phase 15)', () => {
  /** Erzeuger → Pumpe → Heizkörper, Rücklauf über Reihenpuffer zurück zum Erzeuger. */
  function makeSeriesBufferCircuit(returnLength: number) {
    const gen = createDefaultNode('heat-generator', { x: 0, y: 200 });
    gen.id = 'gen';
    Object.assign(gen.data, { pumpMode: 'constant', pumpConstantFlow: 0.5, maxPower: 4000 });

    const pump = createDefaultNode('pump', { x: 200, y: 0 });
    pump.id = 'pump';
    Object.assign(pump.data, { mode: 'constant-pressure', constantPressure: 8000 });

    const rad = createDefaultNode('radiator', { x: 400, y: 0 });
    rad.id = 'rad';
    Object.assign(rad.data, { kVs: 0.4 });

    const buf = createDefaultNode('buffer', { x: 600, y: 200 });
    buf.id = 'buf';
    Object.assign(buf.data, { topology: 'series-return', bufferVolume: 300, bufferLayers: 10 });

    const edges: PipeEdgeData[] = [
      { id: 'e1', source: 'gen', sourceHandle: 'hot-out', target: 'pump', type: 'pipe', data: { innerDiameter: 22, length: 2 } },
      { id: 'e2', source: 'pump', target: 'rad', type: 'pipe', data: { innerDiameter: 15, length: 5 } },
      { id: 'e3', source: 'rad', target: 'buf', targetHandle: 'in', type: 'pipe', data: { innerDiameter: 20, length: 3 } },
      { id: 'e4', source: 'buf', sourceHandle: 'out', target: 'gen', targetHandle: 'cold-in', type: 'pipe', data: { innerDiameter: 22, length: returnLength } },
    ];

    return { nodes: [gen, pump, rad, buf] as HydraNode[], edges };
  }

  it('erkennt Vorlauf- und Rücklaufrolle der Geräteleitungen', () => {
    const { nodes, edges } = makeSeriesBufferCircuit(2);
    const result = solveHydraulics(nodes, edges, new Map([['rad', 20]]), { supplyTemp: 60 });
    expect(result.error).toBeUndefined();
    expect(result.railByEdge?.get('e1')).toBe('vl');
    expect(result.railByEdge?.get('e3')).toBe('rl');
    expect(result.railByEdge?.get('e4')).toBe('rl');
    // Kundenleitung bleibt Einlinien-Darstellung
    expect(result.railByEdge?.get('e2')).toBe('both');
  });

  it('Rücklaufkette wirkt im Widerstand (längere RL-Leitung → weniger Volumenstrom)', () => {
    const short = makeSeriesBufferCircuit(2);
    const long = makeSeriesBufferCircuit(20);
    const opts = new Map([['rad', 20]]);
    const rShort = solveHydraulics(short.nodes, short.edges, opts, { supplyTemp: 60 });
    const rLong = solveHydraulics(long.nodes, long.edges, opts, { supplyTemp: 60 });
    expect(rShort.error).toBeUndefined();
    expect(rLong.error).toBeUndefined();
    expect(rLong.totalFlowM3h).toBeLessThan(rShort.totalFlowM3h);
    // Der Puffer selbst gehört zur RL-Kette, nicht zum Vorlauf-Baum
    expect(rShort.topology?.rlChainEdgeIds).toEqual(['e4']);
    expect(rShort.topology?.treeEdgeIds.has('e3')).toBe(false);
    expect(rShort.topology?.anchor?.nodeId).toBe('rad');
  });

  it('Geräteleitung trägt den Kreislaufvolumenstrom zur Anzeige', () => {
    const { nodes, edges } = makeSeriesBufferCircuit(2);
    const result = solveHydraulics(nodes, edges, new Map([['rad', 20]]), { supplyTemp: 60 });
    expect(result.edgeFlows.get('e1')).toBeCloseTo(result.totalFlowM3h, 9);
    expect(result.edgeFlows.get('e4')).toBeCloseTo(result.totalFlowM3h, 9);
  });

  it('Reihenpuffer im Vorlauf: Warnung statt stiller Fehlrechnung', () => {
    const gen = createDefaultNode('heat-generator', { x: 0, y: 0 });
    gen.id = 'gen';
    Object.assign(gen.data, { pumpMode: 'constant', pumpConstantFlow: 0.5 });
    const pump = createDefaultNode('pump', { x: 100, y: 0 });
    pump.id = 'pump';
    Object.assign(pump.data, { mode: 'constant-pressure', constantPressure: 8000 });
    const rad = createDefaultNode('radiator', { x: 400, y: 0 });
    rad.id = 'rad';
    Object.assign(rad.data, { kVs: 0.4 });
    const buf = createDefaultNode('buffer', { x: 250, y: 0 });
    buf.id = 'buf';
    Object.assign(buf.data, { topology: 'series-return' });

    const edges: PipeEdgeData[] = [
      { id: 'e1', source: 'gen', sourceHandle: 'hot-out', target: 'pump', type: 'pipe', data: { innerDiameter: 22, length: 2 } },
      { id: 'e2', source: 'pump', sourceHandle: 'out', target: 'buf', targetHandle: 'in', type: 'pipe', data: { innerDiameter: 20, length: 2 } },
      { id: 'e3', source: 'buf', sourceHandle: 'out', target: 'rad', type: 'pipe', data: { innerDiameter: 20, length: 3 } },
      { id: 'e4', source: 'rad', target: 'gen', targetHandle: 'cold-in', type: 'pipe', data: { innerDiameter: 20, length: 2 } },
    ];

    const result = solveHydraulics([gen, pump, rad, buf] as HydraNode[], edges, new Map([['rad', 20]]), { supplyTemp: 60 });
    expect(result.error).toBeUndefined();
    expect(result.topology?.warnings.map(w => w.code)).toContain('series-buffer-in-supply-line');
    // Altdaten-Verhalten: Durchlauf bleibt hydraulisch nutzbar
    expect(result.topology?.treeEdgeIds.has('e3')).toBe(true);
  });

  it('explizite Rolle `vl` zählt die Leitung nur einmal (eine Rail statt zwei)', () => {
    const build = (rail?: 'vl' | 'both') => {
      const src = createDefaultNode('source', { x: 0, y: 0 });
      src.id = 'src';
      const pump = createDefaultNode('pump', { x: 100, y: 0 });
      pump.id = 'pump';
      Object.assign(pump.data, { mode: 'constant-pressure', constantPressure: 8000 });
      const rad = createDefaultNode('radiator', { x: 300, y: 0 });
      rad.id = 'rad';
      Object.assign(rad.data, { kVs: 0.4 });
      const edges: PipeEdgeData[] = [
        { id: 'e1', source: 'src', target: 'pump', type: 'pipe', data: { innerDiameter: 20, length: 2 } },
        { id: 'e2', source: 'pump', target: 'rad', type: 'pipe', data: { innerDiameter: 15, length: 8, rail } },
      ];
      return { nodes: [src, pump, rad] as HydraNode[], edges };
    };
    const one = build('vl');
    const both = build();
    const opts = new Map([['rad', 20]]);
    const rOne = solveHydraulics(one.nodes, one.edges, opts, { supplyTemp: 60 });
    const rBoth = solveHydraulics(both.nodes, both.edges, opts, { supplyTemp: 60 });
    expect(rOne.error).toBeUndefined();
    expect(rBoth.error).toBeUndefined();
    expect(rOne.totalFlowM3h).toBeGreaterThan(rBoth.totalFlowM3h);
  });

  // ── Primärkreis des 4-Anschluss-Puffers ───────────────────────────────────

  /** Erzeuger → Puffer (Primärseite) und Puffer (Sekundärseite) → Pumpe → Heizkörper. */
  function makeParallelBufferCircuit(genPump: Record<string, unknown>) {
    const gen = createDefaultNode('heat-generator', { x: 0, y: 300 });
    gen.id = 'gen';
    Object.assign(gen.data, {
      mode: 'constant', maxPower: 4000, minPower: 0, targetTemp: 65, proportionalBand: 5,
      sensor: { type: 'buffer-layer', layerIndex: 9 },
      pumpMode: 'constant', pumpMinFlow: 0.3, pumpMaxFlow: 1, pumpConstantFlow: 0.6,
      ...genPump,
    });

    const buf = createDefaultNode('buffer', { x: 300, y: 300 });
    buf.id = 'buf';
    Object.assign(buf.data, { topology: 'parallel', bufferVolume: 300, bufferLayers: 10 });

    const pump = createDefaultNode('pump', { x: 500, y: 0 });
    pump.id = 'pump';
    Object.assign(pump.data, { mode: 'constant-pressure', constantPressure: 8000 });

    const rad = createDefaultNode('radiator', { x: 700, y: 0 });
    rad.id = 'rad';
    Object.assign(rad.data, { kVs: 0.4 });

    const edges: PipeEdgeData[] = [
      { id: 'p1', source: 'gen', sourceHandle: 'hot-out', target: 'buf', targetHandle: 'prim-top', type: 'pipe', data: { innerDiameter: 22, length: 2 } },
      { id: 'p2', source: 'buf', sourceHandle: 'prim-bot', target: 'gen', targetHandle: 'cold-in', type: 'pipe', data: { innerDiameter: 22, length: 2 } },
      { id: 's1', source: 'buf', sourceHandle: 'sec-top', target: 'pump', type: 'pipe', data: { innerDiameter: 20, length: 3 } },
      { id: 's2', source: 'pump', target: 'rad', type: 'pipe', data: { innerDiameter: 15, length: 5 } },
    ];
    return { nodes: [gen, buf, pump, rad] as HydraNode[], edges };
  }

  it('Primärkreis: Volumenstrom der Erzeugerpumpe wird sichtbar', () => {
    const { nodes, edges } = makeParallelBufferCircuit({ pumpMode: 'constant', pumpConstantFlow: 0.6 });
    const result = solveHydraulics(nodes, edges, new Map([['rad', 20]]), { supplyTemp: 60 });
    expect(result.error).toBeUndefined();
    expect(result.topology?.primaryEdgeIds.sort()).toEqual(['p1', 'p2']);
    expect(result.primaryFlowM3h).toBeCloseTo(0.6, 6);
    // Beide Primärleitungen führen den Erzeugervolumenstrom …
    expect(result.edgeFlows.get('p1')).toBeCloseTo(0.6, 6);
    expect(result.edgeFlows.get('p2')).toBeCloseTo(0.6, 6);
    // … der Sekundärkreis hat einen eigenen, anderen Volumenstrom
    expect(result.edgeFlows.get('s2')).toBeCloseTo(result.totalFlowM3h, 6);
    expect(Math.abs(result.totalFlowM3h - 0.6)).toBeGreaterThan(0.01);
    expect(result.primaryPumpPressurePa).toBeGreaterThan(0);
  });

  it('Primärkreis: proportionaler Modus ist variabel (Auslegung = Volllast)', () => {
    const { nodes, edges } = makeParallelBufferCircuit({
      pumpMode: 'proportional', pumpMinFlow: 0.2, pumpMaxFlow: 0.9,
    });
    const design = solveHydraulics(nodes, edges, new Map([['rad', 20]]), { supplyTemp: 60 });
    expect(design.primaryFlowM3h).toBeCloseTo(0.9, 6); // statisch: Auslegungspunkt

    // Simulationsseitige Vorgabe (z. B. 50 % Leistung) hat Vorrang
    const half = solveHydraulics(nodes, edges, new Map([['rad', 20]]), {
      supplyTemp: 60, generatorFlow: 0.55,
    });
    expect(half.primaryFlowM3h).toBeCloseTo(0.55, 6);
  });

  it('Primärkreis: Druckmodus wird aus Rohrnetz und Kennlinie gelöst', () => {
    const atPressure = (p: number) => {
      // Ohne Envelope, damit der eingestellte Druck unverfälscht anliegt (hier soll
      // nur die Kopplung Druck ↔ Durchfluss des Primärkreises geprüft werden).
      const { nodes, edges } = makeParallelBufferCircuit({
        pumpMode: 'constant-pressure', pumpConstantPressure: p, pumpApplyCurveLimit: false,
      });
      return solveHydraulics(nodes, edges, new Map([['rad', 20]]), { supplyTemp: 60 });
    };
    const low = atPressure(3000);
    const high = atPressure(12000);

    expect(low.primaryPumpPressurePa).toBeCloseTo(3000, 0);
    expect(high.primaryPumpPressurePa).toBeCloseTo(12000, 0);
    // Vierfacher Druck → doppelter Volumenstrom (Δp = R · Q²)
    expect(high.primaryFlowM3h! / low.primaryFlowM3h!).toBeCloseTo(2, 1);
    expect(low.primaryFlowM3h).toBeGreaterThan(0);
  });
});
