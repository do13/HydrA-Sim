import { describe, it, expect } from 'vitest';
import {
  analyzeEdges, classifyEdges, discoverTopology, terminalsOf, portPairsOf,
  isOutPortOfPassThrough, type TopologyWarningCode,
} from '../engine/topology';
import type { HydraNode, PipeEdgeData } from '../types';
import { createDefaultNode } from '../types';

// ── Hilfsmittel ───────────────────────────────────────────────────────────────

function node(kind: Parameters<typeof createDefaultNode>[0], id: string, data: Record<string, unknown> = {}): HydraNode {
  const n = createDefaultNode(kind, { x: 0, y: 0 });
  n.id = id;
  Object.assign(n.data as Record<string, unknown>, data);
  return n;
}

const pipe = (id: string, source: string, target: string, sourceHandle?: string, targetHandle?: string): PipeEdgeData =>
  ({ id, source, target, type: 'pipe', sourceHandle, targetHandle, data: { innerDiameter: 20, length: 3 } }) as PipeEdgeData;

const codes = (w: { code: TopologyWarningCode }[]) => w.map(x => x.code);

// ── Anschluss-Modell ──────────────────────────────────────────────────────────

describe('Anschluss-Modell', () => {
  it('Pumpe hat Ein- und Ausgang', () => {
    expect(terminalsOf(node('pump', 'p')).map(t => t.id)).toEqual(['in', 'out']);
    expect(portPairsOf(node('pump', 'p'))).toEqual([{ inId: 'in', outId: 'out' }]);
  });

  it('Puffer parallel hat zwei getrennte Paare', () => {
    const buf = node('buffer', 'b', { topology: 'parallel' });
    expect(portPairsOf(buf)).toEqual([
      { inId: 'prim-top', outId: 'prim-bot' },
      { inId: 'sec-bot', outId: 'sec-top' },
    ]);
  });

  it('Puffer series-return liegt im Rücklauf', () => {
    const buf = node('buffer', 'b', { topology: 'series-return' });
    expect(terminalsOf(buf).every(t => t.rail === 'rl')).toBe(true);
    expect(portPairsOf(buf)).toEqual([{ inId: 'in', outId: 'out' }]);
  });

  it('Ausgang eines durchströmten Geräts ist erkennbar', () => {
    expect(isOutPortOfPassThrough(node('pump', 'p'), undefined)).toBe(true);
    expect(isOutPortOfPassThrough(node('pump', 'p'), 'out')).toBe(true);
    expect(isOutPortOfPassThrough(node('buffer', 'b', { topology: 'series-return' }), 'out')).toBe(true);
    expect(isOutPortOfPassThrough(node('buffer', 'b', { topology: 'series-return' }), 'in')).toBe(false);
    // Parallelpuffer: uneindeutig ohne Handle
    expect(isOutPortOfPassThrough(node('buffer', 'b', { topology: 'parallel' }), undefined)).toBe(false);
    expect(isOutPortOfPassThrough(node('radiator', 'r'), undefined)).toBe(false);
  });
});

// ── Rollen-Ableitung ──────────────────────────────────────────────────────────

describe('Rollen-Ableitung (rail)', () => {
  it('ungenutzte Handles bleiben `both` (Altdaten-Kompatibilität)', () => {
    const nodes = [node('source', 'src'), node('pump', 'p'), node('radiator', 'r')];
    const edges = [pipe('e1', 'src', 'p'), pipe('e2', 'p', 'r')];
    const rails = classifyEdges(nodes, edges);
    expect(rails.get('e1')).toBe('both');
    expect(rails.get('e2')).toBe('both');
  });

  it('Erzeuger-Ausgang und -Rücklauf werden explizit klassifiziert', () => {
    const nodes = [node('heat-generator', 'gen'), node('pump', 'p')];
    const edges = [
      pipe('e1', 'gen', 'p', 'hot-out'),
      pipe('e2', 'p', 'gen', 'out', 'cold-in'),
    ];
    const rails = classifyEdges(nodes, edges);
    expect(rails.get('e1')).toBe('vl');
    expect(rails.get('e2')).toBe('rl');
  });

  it('Erzeuger ohne angeschlossenen Rücklauf: Vorlauf-Leitung bleibt Vor- und Rücklauf', () => {
    const nodes = [node('heat-generator', 'gen'), node('tee', 't'), node('radiator', 'r')];
    const edges = [pipe('e1', 'gen', 't', 'hot-out'), pipe('e2', 't', 'r', 'out')];
    const rails = classifyEdges(nodes, edges);
    expect(rails.get('e1')).toBe('both');
    expect(rails.get('e2')).toBe('both');
  });

  it('manuell gesetzte Rolle hat Vorrang', () => {
    const nodes = [node('heat-generator', 'gen'), node('tee', 't')];
    const e1 = { ...pipe('e1', 'gen', 't', 'hot-out'), data: { innerDiameter: 20, length: 3, rail: 'vl' } } as PipeEdgeData;
    expect(classifyEdges(nodes, [e1]).get('e1')).toBe('vl');
  });

  it('ein einseitig typisierter Anschluss bestimmt die Rolle', () => {
    const nodes = [node('buffer', 'b', { topology: 'parallel' }), node('pump', 'p')];
    const edges = [pipe('e1', 'b', 'p', 'sec-top')];
    expect(classifyEdges(nodes, edges).get('e1')).toBe('vl');
  });

  it('Widerspruch Vorlauf/Rücklauf erzeugt Warnung', () => {
    const nodes = [node('heat-generator', 'gen'), node('buffer', 'b', { topology: 'parallel' })];
    const edges = [pipe('e1', 'gen', 'b', 'hot-out', 'sec-bot')];
    const { railByEdge, warnings } = analyzeEdges(nodes, edges);
    expect(railByEdge.get('e1')).toBe('both');
    expect(codes(warnings)).toContain('rail-conflict');
  });
});

// ── Legacy-Netz ───────────────────────────────────────────────────────────────

describe('Erkundung – klassisches Einlinien-Netz', () => {
  const nodes = [
    node('source', 'src'),
    node('pump', 'p'),
    node('tee', 'tee'),
    node('radiator', 'r1'),
    node('radiator', 'r2'),
  ];
  const edges = [
    pipe('e1', 'src', 'p'),
    pipe('e2', 'p', 'tee'),
    pipe('e3', 'tee', 'r1', 'a'),
    pipe('e4', 'tee', 'r2', 'b'),
  ];

  it('Fahrer, Einspeisekante und Baum werden bestimmt', () => {
    const topo = discoverTopology(nodes, edges);
    expect(topo.driverNodeId).toBe('p');
    expect(topo.driverKind).toBe('pump');
    expect(topo.supplyEdgeId).toBe('e2');
    expect([...topo.treeEdgeIds].sort()).toEqual(['e3', 'e4']);
    expect(topo.vlUpstreamEdgeIds).toEqual([]);
    expect(topo.rlChainEdgeIds).toEqual([]);
    expect(topo.rlSink).toBeNull();
    expect(topo.warnings).toEqual([]);
  });
});

// ── Erzeuger direkt am Heizkreis ──────────────────────────────────────────────

describe('Erkundung – Erzeuger speist die Pumpe', () => {
  const nodes = [node('heat-generator', 'gen'), node('pump', 'p'), node('radiator', 'r')];
  const edges = [
    pipe('e1', 'gen', 'p', 'hot-out'),
    pipe('e2', 'p', 'r'),
    pipe('e3', 'r', 'gen', undefined, 'cold-in'),
  ];

  it('VL-Kette oberhalb der Pumpe und RL-Senke werden gefunden', () => {
    const topo = discoverTopology(nodes, edges);
    expect(topo.driverNodeId).toBe('p');
    expect(topo.supplyEdgeId).toBe('e2');
    expect(topo.vlUpstreamEdgeIds).toEqual(['e1']);
    expect(topo.rlSink).toEqual({ nodeId: 'gen', portId: 'cold-in' });
    expect(topo.treeEdgeIds.has('e3')).toBe(false); // Rücklauf ist kein Baum-Teil
  });

  it('Erzeuger als Fahrer (keine Pumpe) nutzt eigenen Rücklauf als Senke', () => {
    const genOnly = [node('heat-generator', 'gen'), node('radiator', 'r')];
    const genEdges = [
      pipe('e1', 'gen', 'r', 'hot-out'),
      pipe('e2', 'r', 'gen', undefined, 'cold-in'),
    ];
    const topo = discoverTopology(genOnly, genEdges);
    expect(topo.driverNodeId).toBe('gen');
    expect(topo.rlSink).toEqual({ nodeId: 'gen', portId: 'cold-in' });
  });
});

// ── Reihenpuffer im Rücklauf (Ziel-Topologie) ─────────────────────────────────

describe('Erkundung – Reihenpuffer im Rücklauf', () => {
  const nodes = [
    node('heat-generator', 'gen'),
    node('pump', 'p'),
    node('radiator', 'r'),
    node('buffer', 'buf', { topology: 'series-return' }),
  ];
  const edges = [
    pipe('e1', 'gen', 'p', 'hot-out'),
    pipe('e2', 'p', 'r'),
    pipe('e3', 'r', 'buf', undefined, 'in'),
    pipe('e4', 'buf', 'gen', 'out', 'cold-in'),
  ];

  it('Puffer ist Teil der RL-Kette, nicht des Vorlauf-Baums', () => {
    const topo = discoverTopology(nodes, edges);
    expect(topo.railByEdge.get('e3')).toBe('rl');
    expect(topo.railByEdge.get('e4')).toBe('rl');
    expect(topo.treeEdgeIds.has('e3')).toBe(false);
    expect(topo.rlChainEdgeIds).toEqual(['e4']);
    expect(topo.anchor).toEqual({ nodeId: 'r', portId: '' });
    expect(topo.rlSink).toEqual({ nodeId: 'gen', portId: 'cold-in' });
    expect(codes(topo.warnings)).not.toContain('series-buffer-in-supply-line');
  });
});

describe('Erkundung – Reihenpuffer im Vorlauf (Fehlverdrahtung)', () => {
  const nodes = [
    node('heat-generator', 'gen'),
    node('pump', 'p'),
    node('radiator', 'r'),
    node('buffer', 'buf', { topology: 'series-return' }),
  ];
  const edges = [
    pipe('e1', 'gen', 'p', 'hot-out'),
    pipe('e2', 'p', 'buf', 'out', 'in'),
    pipe('e3', 'buf', 'r', 'out'),
    pipe('e4', 'r', 'gen', undefined, 'cold-in'),
  ];

  it('wird erkannt und wie bisher als Durchlauf behandelt', () => {
    const topo = discoverTopology(nodes, edges);
    expect(codes(topo.warnings)).toContain('series-buffer-in-supply-line');
    // Altdaten-Verhalten: die Pufferstrecke bleibt durchlaufbar
    expect(topo.supplyEdgeId).toBe('e2');
    expect(topo.treeEdgeIds.has('e3')).toBe(true);
  });
});

// ── 4-Anschluss-Puffer ────────────────────────────────────────────────────────

describe('Erkundung – Parallelpuffer (4-Anschluss)', () => {
  const nodes = [
    node('heat-generator', 'gen', { pumpMode: 'constant' }),
    node('buffer', 'buf', { topology: 'parallel' }),
    node('pump', 'p'),
    node('radiator', 'r'),
  ];
  const edges = [
    pipe('e1', 'gen', 'buf', 'hot-out', 'prim-top'),
    pipe('e2', 'buf', 'gen', 'prim-bot', 'cold-in'),
    pipe('e3', 'buf', 'p', 'sec-top'),
    pipe('e4', 'p', 'r'),
  ];

  it('Primärkreis verfälscht den Sekundärkreis nicht', () => {
    const topo = discoverTopology(nodes, edges);
    expect(topo.driverNodeId).toBe('p');
    expect(topo.supplyEdgeId).toBe('e4');
    expect(topo.vlUpstreamEdgeIds).toEqual(['e3']);
    // RL-Senke ist der Sekundärrücklauf des Puffers, nicht der Erzeuger
    expect(topo.rlSink).toEqual({ nodeId: 'buf', portId: 'sec-bot' });
    expect(topo.rlChainEdgeIds).toEqual([]);
    expect(topo.treeEdgeIds.has('e1')).toBe(false);
    expect(topo.treeEdgeIds.has('e2')).toBe(false);
  });

  it('gezeichneter Sekundärrücklauf wird zur RL-Kette', () => {
    const withReturn = [...edges, pipe('e5', 'r', 'buf', undefined, 'sec-bot')];
    const topo = discoverTopology(nodes, withReturn);
    expect(topo.rlSink).toEqual({ nodeId: 'buf', portId: 'sec-bot' });
    expect(topo.rlChainEdgeIds).toEqual([]);
    expect(topo.anchor).toEqual({ nodeId: 'r', portId: '' });
  });

  it('Primärrücklauf gehört zur geschlossenen Primärkette', () => {
    const topo = discoverTopology(nodes, edges);
    expect(topo.railByEdge.get('e1')).toBe('vl');
    expect(topo.railByEdge.get('e2')).toBe('rl');
  });
});

// ── Warnungen ─────────────────────────────────────────────────────────────────

describe('Warnungen', () => {
  it('meldet fehlenden Erzeuger-Rücklauf', () => {
    const nodes = [node('heat-generator', 'gen'), node('radiator', 'r')];
    const edges = [pipe('e1', 'gen', 'r', 'hot-out')];
    const topo = discoverTopology(nodes, edges);
    expect(codes(topo.warnings)).toContain('generator-cold-in-unconnected');
  });

  it('meldet Rücklaufkante, die im Vorlaufpfad liegt', () => {
    const nodes = [
      node('heat-generator', 'gen'),
      node('pump', 'p'),
      node('tee', 'tee'),
      node('buffer', 'buf', { topology: 'parallel' }),
      node('radiator', 'r'),
    ];
    const edges = [
      pipe('e1', 'gen', 'p', 'hot-out'),
      pipe('e2', 'p', 'tee'),
      pipe('e3', 'tee', 'r', 'a'),
      pipe('e4', 'tee', 'buf', 'b', 'sec-bot'),
    ];
    const topo = discoverTopology(nodes, edges);
    expect(codes(topo.warnings)).toContain('return-edge-in-supply-path');
    expect(topo.treeEdgeIds.has('e4')).toBe(false);
    expect(topo.treeEdgeIds.has('e3')).toBe(true);
  });
});

describe('Direkt angeschlossener Erzeuger – Hydraulik', () => {
  it('Vorlauf-Anschluss explizit oder nicht: gleicher Druckverlust und Durchfluss', async () => {
    const { solveHydraulics } = await import('../engine/hydraulics');
    const nodes = [
      node('heat-generator', 'gen', { pumpMode: 'constant-pressure', pumpConstantPressure: 10000, pumpApplyCurveLimit: false }),
      node('tee', 't'),
      node('radiator', 'r1', { kVs: 0.5 }),
      node('radiator', 'r2', { kVs: 0.5 }),
    ];
    const build = (handle?: string) => [
      { ...pipe('e1', 'gen', 't', handle), data: { innerDiameter: 16, length: 20 } } as PipeEdgeData,
      pipe('e2', 't', 'r1', 'out'),
      pipe('e3', 't', 'r2', 'out'),
    ];
    const temps = new Map([['r1', 15], ['r2', 15]]);
    const flow = (edges: PipeEdgeData[]) =>
      solveHydraulics(nodes, edges, temps, { supplyTemp: 45 }).radiatorFlows.reduce((s, r) => s + r.flowM3h, 0);
    expect(flow(build('hot-out'))).toBeCloseTo(flow(build()), 6);
  });
});
