/**
 * VL/RL-Topologie (Phase 15)
 *
 * Der Solver arbeitet weiterhin mit einem Baum ab einer einspeisenden Quelle
 * ("Fahrer" = Pumpe oder Wärmeerzeuger). Zusätzlich wird hier ermittelt,
 * *welche* Fluid-Rolle (rail) eine Rohrleitung hat:
 *
 *   - `both` – klassische Einlinien-Darstellung: eine Linie steht für Vorlauf
 *     **und** Rücklauf (Länge wird intern verdoppelt).
 *   - `vl`   – nur Vorlauf (explizit an Geräte-Anschlüsse verdrahtet).
 *   - `rl`   – nur Rücklauf (Geräteleitung, z. B. Reihenpuffer oder Primärseite).
 *
 * Die Rolle wird **abgeleitet** (aus den Handle-IDs der Kanten) und nicht
 * persistiert: Handle-IDs ohne Typangabe (z. B. `a`/`b` am T-Stück oder
 * gänzlich fehlende Handles in Altdaten) bleiben `both`, wodurch sich für
 * bestehende Netzwerke keine Zahl ändert.
 *
 * Abgeleitet werden außerdem:
 *   - `supplyEdgeId`      – Kante vom Fahrer in den Heizkreis (Beginn des Baums)
 *   - `treeEdgeIds`       – alle Kanten unterhalb des Fahrers (Kunden-Baum)
 *   - `vlUpstreamEdgeIds` – explizite VL-Geräteleitungen oberhalb des Fahrers
 *   - `rlChainEdgeIds`    – explizite RL-Geräteleitungen (Anker → RL-Senke)
 *   - `rlSink` / `anchor` – Ende und Anfang der Rücklaufkette
 */
import type { BufferData, HydraNode, PipeEdgeData, PipeRail } from '../types';

// ── Anschluss-Modell ──────────────────────────────────────────────────────────

export type TerminalDir = 'in' | 'out';

export interface Terminal {
  id: string;
  dir: TerminalDir;
  /** Bekannte Fluid-Rolle; `undefined` = kontextabhängig (z. B. Pumpe). */
  rail?: 'vl' | 'rl';
}

/** Zwei Anschlüsse eines Geräts, die denselben Teilstrom führen (in → out). */
export interface PortPair {
  inId: string;
  outId: string;
}

const t = (id: string, dir: TerminalDir, rail?: 'vl' | 'rl'): Terminal => ({ id, dir, rail });

/** Anschlüsse eines Knotens. */
export function terminalsOf(node: HydraNode): Terminal[] {
  switch (node.type) {
    case 'pump':
      return [t('in', 'in'), t('out', 'out')];
    case 'heat-generator':
      return [t('hot-out', 'out', 'vl'), t('cold-in', 'in', 'rl')];
    case 'buffer': {
      const d = node.data as BufferData;
      return d.topology === 'parallel'
        ? [
            t('prim-top', 'in', 'vl'),
            t('prim-bot', 'out', 'rl'),
            t('sec-bot', 'in', 'rl'),
            t('sec-top', 'out', 'vl'),
          ]
        : [t('in', 'in', 'rl'), t('out', 'out', 'rl')];
    }
    case 'source':
      return [t('out', 'out')];
    case 'tee':
      return [t('a', 'out'), t('b', 'out'), t('out', 'out')];
    case 'radiator':
      // Vorlauf ein (links), Rücklauf aus (rechts) – ein Heizkörper gibt nur
      // Rücklaufwasser ab, daher ist sein Ausgang immer `rl`.
      return [t('in', 'in'), t('rl-out', 'out', 'rl')];
    case 'flow-bypass':
      return [t('in', 'in')];
    case 'mixer':
      // Primärvorlauf ein (links), gemischter Vorlauf aus (rechts). Der
      // Mischerrücklauf ist wie beim Heizkörper implizit.
      return [t('in', 'in'), t('out', 'out')];
  }
}

/**
 * Anschluss-Paare (Teilstrecken) eines Geräts. Ein Puffer mit 4 Anschlüssen hat
 * zwei Paare (Primär-/Sekundärseite), die hydraulisch nichts miteinander zu tun
 * haben – Wasser wird über die Speichermasse gekoppelt, nicht über Rohre.
 */
export function portPairsOf(node: HydraNode): PortPair[] {
  switch (node.type) {
    case 'pump':
      return [{ inId: 'in', outId: 'out' }];
    case 'buffer': {
      const d = node.data as BufferData;
      return d.topology === 'parallel'
        ? [
            { inId: 'prim-top', outId: 'prim-bot' },
            { inId: 'sec-bot', outId: 'sec-top' },
          ]
        : [{ inId: 'in', outId: 'out' }];
    }
    default:
      return [];
  }
}

/** Gerät, das Wasser unverändert (nur druckverlustbehaftet) weiterleitet. */
export function isPassThrough(node: HydraNode): boolean {
  return node.type === 'pump' || node.type === 'buffer';
}

// ── Anschluss-Auflösung ───────────────────────────────────────────────────────

interface ResolvedTerminal {
  terminal: Terminal;
  /** true, wenn die Rolle explizit aus einer angegebenen Handle-ID stammt. */
  explicit: boolean;
}

/**
 * Löst einen Handle auf einen Anschluss auf.
 * `explicit === true` heißt: die Kante wurde bewusst an diesen Anschluss gezeichnet,
 * nur dann darf die Fluid-Rolle des Anschlusses übernommen werden.
 * Ohne Handle-ID wird lediglich die Richtung abgeleitet (eindeutige Anschlüsse).
 */
export function resolveTerminal(
  node: HydraNode,
  handleId: string | null | undefined,
  side: 'source' | 'target'
): ResolvedTerminal | undefined {
  const terms = terminalsOf(node);
  if (handleId != null && handleId !== '') {
    const exact = terms.find(x => x.id === handleId);
    if (exact) {
      const expected: TerminalDir = side === 'source' ? 'out' : 'in';
      if (exact.dir === expected) return { terminal: exact, explicit: true };
      return { terminal: exact, explicit: false };
    }
  }
  const expected: TerminalDir = side === 'source' ? 'out' : 'in';
  const candidates = terms.filter(x => x.dir === expected);
  return candidates.length === 1 ? { terminal: candidates[0], explicit: false } : undefined;
}

/** Trifft die Handle-ID genau diesen Anschluss? Ohne Handle nur bei Eindeutigkeit. */
export function matchesSpecificInPort(node: HydraNode, handleId: string | null | undefined, portId: string): boolean {
  if (handleId != null && handleId !== '') return handleId === portId;
  const inPorts = terminalsOf(node).filter(x => x.dir === 'in');
  return inPorts.length === 1 && inPorts[0].id === portId;
}

/** Trifft die Handle-ID einen eingehenden Anschluss des Knotens? */
export function matchesInPort(node: HydraNode, handleId: string | null | undefined): boolean {
  const r = resolveTerminal(node, handleId, 'target');
  return r?.terminal.dir === 'in';
}

/** Trifft die Handle-ID einen ausgehenden Anschluss des Knotens? */
export function matchesOutPort(node: HydraNode, handleId: string | null | undefined): boolean {
  const r = resolveTerminal(node, handleId, 'source');
  return r?.terminal.dir === 'out';
}

/** Anschluss-Paar, zu dem ein ausgehender Anschluss gehört (bzw. das einzige Paar). */
export function pairWithOutPort(node: HydraNode, handleId: string | null | undefined): PortPair | null {
  const pairs = portPairsOf(node);
  if (handleId != null && handleId !== '') return pairs.find(p => p.outId === handleId) ?? null;
  return pairs.length === 1 ? pairs[0] : null;
}

/** Anschluss-Paar, zu dem ein eingehender Anschluss gehört (bzw. das einzige Paar). */
export function pairWithInPort(node: HydraNode, handleId: string | null | undefined): PortPair | null {
  const pairs = portPairsOf(node);
  if (handleId != null && handleId !== '') return pairs.find(p => p.inId === handleId) ?? null;
  return pairs.length === 1 ? pairs[0] : null;
}

/**
 * Ist der Anschluss ein Ausgang eines durchströmten Geräts? Nur solche Kanten
 * dürfen als RL klassifiziert und trotzdem vorwärts durchlaufen werden
 * (Reihenpuffer im Vorlauf gezeichnet = Altdaten-Fall).
 */
export function isOutPortOfPassThrough(node: HydraNode, handleId: string | null | undefined): boolean {
  if (!isPassThrough(node)) return false;
  return pairWithOutPort(node, handleId) !== null;
}

// ── Warnungen ─────────────────────────────────────────────────────────────────

export type TopologyWarningCode =
  | 'rail-conflict'
  | 'series-buffer-in-supply-line'
  | 'series-buffer-not-in-return'
  | 'return-edge-in-supply-path'
  | 'rl-chain-branched'
  | 'generator-cold-in-unconnected'
  | 'generator-pump-params-ineffective'
  | 'mixer-nested';

export interface TopologyWarning {
  code: TopologyWarningCode;
  message: string;
  nodeIds: string[];
  edgeIds: string[];
}

// ── Kantenanalyse ─────────────────────────────────────────────────────────────

export interface EdgeInfo {
  edge: PipeEdgeData;
  source: HydraNode;
  target: HydraNode;
  rail: PipeRail;
  sourceTerminal?: ResolvedTerminal;
  targetTerminal?: ResolvedTerminal;
}

function emptyWarn(code: TopologyWarningCode, message: string, nodeIds: string[], edgeIds: string[]): TopologyWarning {
  return { code, message, nodeIds, edgeIds };
}

/** Ordnet jeder Kante eine Fluid-Rolle zu und sammelt Verdrahtungswarnungen. */
export function analyzeEdges(nodes: HydraNode[], edges: PipeEdgeData[]): {
  infos: EdgeInfo[];
  railByEdge: Map<string, PipeRail>;
  warnings: TopologyWarning[];
} {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const infos: EdgeInfo[] = [];
  const warnings: TopologyWarning[] = [];
  const railByEdge = new Map<string, PipeRail>();

  for (const edge of edges) {
    const source = byId.get(edge.source);
    const target = byId.get(edge.target);
    if (!source || !target) continue;

    const sourceTerminal = resolveTerminal(source, edge.sourceHandle, 'source');
    const targetTerminal = resolveTerminal(target, edge.targetHandle, 'target');
    const srcRail = sourceTerminal?.explicit ? sourceTerminal.terminal.rail : undefined;
    const tgtRail = targetTerminal?.explicit ? targetTerminal.terminal.rail : undefined;
    const override = edge.data?.rail;

    let rail: PipeRail;
    if (override) {
      rail = override;
    } else if (srcRail && tgtRail) {
      if (srcRail === tgtRail) {
        rail = srcRail;
      } else {
        warnings.push(emptyWarn(
          'rail-conflict',
          `Widersprüchliche Anschlüsse: Vorlauf (${sourceTerminal!.terminal.id}) mit Rücklauf (${targetTerminal!.terminal.id}) verbunden.`,
          [source.id, target.id], [edge.id]
        ));
        rail = 'both';
      }
    } else {
      rail = srcRail ?? tgtRail ?? 'both';
    }

    if (override && srcRail && tgtRail && override !== 'both' && (override !== srcRail || override !== tgtRail)) {
      warnings.push(emptyWarn(
        'rail-conflict',
        'Manuell gesetzte Rolle widerspricht den Anschlüssen der Kante.',
        [source.id, target.id], [edge.id]
      ));
    }

    railByEdge.set(edge.id, rail);
    infos.push({ edge, source, target, rail, sourceTerminal, targetTerminal });
  }

  // Direkt angeschlossener Erzeuger (Rücklauf `cold-in` frei): Der Rücklauf
  // ist implizit und läuft neben dem Vorlauf zurück. Eine Leitung vom
  // Vorlauf-Ausgang ist dann Vor- *und* Rücklauf (Einlinien-Darstellung) –
  // als reine Vorlaufleitung fiele ihr Rücklauf aus der Druckverlustrechnung.
  for (const gen of nodes.filter(n => n.type === 'heat-generator')) {
    const coldInUsed = infos.some(i =>
      i.target.id === gen.id && i.targetTerminal?.explicit && i.targetTerminal.terminal.id === 'cold-in');
    if (coldInUsed) continue;
    for (const i of infos) {
      if (i.source.id !== gen.id || i.edge.data?.rail || i.rail !== 'vl') continue;
      if (i.targetTerminal?.explicit && i.targetTerminal.terminal.rail) continue; // Ziel ist selbst typisiert
      i.rail = 'both';
      railByEdge.set(i.edge.id, 'both');
    }
  }

  return { infos, railByEdge, warnings };
}

// ── Topologie-Erkundung ───────────────────────────────────────────────────────

/** Bequemer Zugriff auf die abgeleiteten Fluid-Rollen. */
export function classifyEdges(nodes: HydraNode[], edges: PipeEdgeData[]): Map<string, PipeRail> {
  return analyzeEdges(nodes, edges).railByEdge;
}

export type DriverKind = 'pump' | 'heat-generator';

/** Ein Gerät in der VL- oder RL-Kette, in Strömungsrichtung geordnet. */
export interface ChainStep {
  nodeId: string;
  type: HydraNode['type'];
  /** Kante, über die die Kette in dieses Gerät eintritt (fehlt = Kundenrücklauf/Anker). */
  inEdgeId?: string;
  /** Kante, über die die Kette das Gerät verlässt. */
  outEdgeId?: string;
}

export interface TopologyInfo {
  railByEdge: Map<string, PipeRail>;
  driverNodeId: string | null;
  driverKind: DriverKind | null;
  /** Kante vom Fahrer in den Heizkreis. */
  supplyEdgeId: string | null;
  /** Kanten unterhalb des Fahrers (Kunden-Baum). */
  treeEdgeIds: Set<string>;
  /** Explizite VL-Geräteleitungen oberhalb des Fahrers (z. B. Erzeuger → Pumpe). */
  vlUpstreamEdgeIds: string[];
  /** Explizite RL-Geräteleitungen zwischen Anker und RL-Senke. */
  rlChainEdgeIds: string[];
  /** Geräte der Rücklaufkette, in Strömungsrichtung (Kundenrücklauf → RL-Senke). */
  rlChain: ChainStep[];
  /**
   * Leitungen des Primärkreises bei entkoppeltem 4-Anschluss-Puffer
   * (Erzeuger → Puffer-Primärseite → Erzeuger). Der Volumenstrom dieses Kreises
   * wird aus den Erzeugerpumpen-Parametern bestimmt.
   */
  primaryEdgeIds: string[];
  /** RL-Senke des betrachteten Kreises (z. B. `cold-in` des Erzeugers). */
  rlSink: { nodeId: string; portId: string } | null;
  /** Stelle, an der der Kundenrücklauf in die RL-Kette eintritt. */
  anchor: { nodeId: string; portId: string } | null;
  /**
   * Rücklauf-Anschlüsse, an denen der **implizite** Heizkreisrücklauf eintritt
   * (nicht verdrahtet, z. B. `in` eines Reihenpuffers oder `sec-bot` eines
   * 4-Anschluss-Puffers). Dort muss nichts gezeichnet werden – die UI weist
   * darauf hin.
   */
  implicitReturnPorts: { nodeId: string; portId: string }[];
  warnings: TopologyWarning[];
}

/** Ausgangs-Handles, die beim Vorwärtsdurchlaufen ab einem Eingang genutzt werden dürfen. */
function forwardOutHandles(node: HydraNode, enteredPortId: string | null | undefined): (string | null)[] {
  switch (node.type) {
    case 'tee':
      return ['a', 'b', 'out', null];
    case 'mixer':
      return ['out', null];
    case 'pump': {
      const pair = portPairsOf(node)[0];
      return [pair.outId, null];
    }
    case 'buffer': {
      const pair = pairWithInPort(node, enteredPortId);
      return pair ? [pair.outId] : [];
    }
    default:
      return [];
  }
}

/**
 * Ermittelt Fahrer, Kunden-Baum sowie VL-/RL-Ketten.
 * @param railByEdge optionale vorberechnete Rollenzuordnung
 */
export function discoverTopology(
  nodes: HydraNode[],
  edges: PipeEdgeData[],
  railByEdge?: Map<string, PipeRail>
): TopologyInfo {
  const analyzed = analyzeEdges(nodes, edges);
  const info = analyzed.infos;
  const rails = railByEdge ?? analyzed.railByEdge;
  const warnings = [...analyzed.warnings];
  const byId = new Map(nodes.map(n => [n.id, n]));

  const driver =
    nodes.find(n => n.type === 'pump') ??
    nodes.find(n => n.type === 'heat-generator') ??
    null;

  const result: TopologyInfo = {
    railByEdge: rails,
    driverNodeId: driver?.id ?? null,
    driverKind: driver ? (driver.type as DriverKind) : null,
    supplyEdgeId: null,
    treeEdgeIds: new Set<string>(),
    vlUpstreamEdgeIds: [],
    rlChainEdgeIds: [],
    rlChain: [],
    primaryEdgeIds: [],
    rlSink: null,
    anchor: null,
    implicitReturnPorts: [],
    warnings,
  };
  if (!driver) return result;

  // ── Einspeisekante: erster VL-Ausgang des Fahrers ─────────────────────────
  const driverOutEdges = info.filter(i =>
    i.edge.source === driver.id &&
    matchesOutPort(driver, i.edge.sourceHandle) &&
    i.rail !== 'rl'
  );
  const supply = driverOutEdges[0] ?? info.find(i => i.edge.source === driver.id && matchesOutPort(driver, i.edge.sourceHandle));
  if (!supply) return result;
  result.supplyEdgeId = supply.edge.id;

  // ── Primärkreis: Erzeuger + Primärseite eines 4-Anschluss-Puffers ────────
  // Nur wenn der Erzeuger NICHT der Fahrer des Heizkreises ist, bildet er mit
  // der Primärseite des Puffers einen eigenen (entkoppelten) Kreis.
  const parallelBuf = nodes.find(n => n.type === 'buffer' && (n.data as BufferData).topology === 'parallel');
  const genNode = nodes.find(n => n.type === 'heat-generator');
  if (parallelBuf && genNode && driver.type !== 'heat-generator') {
    for (const i of info) {
      const touchesGen = i.source.id === genNode.id || i.target.id === genNode.id;
      const touchesBuf = i.source.id === parallelBuf.id || i.target.id === parallelBuf.id;
      if (touchesGen && touchesBuf) result.primaryEdgeIds.push(i.edge.id);
    }
  }
  const isPrimaryEdge = (edgeId: string) => result.primaryEdgeIds.includes(edgeId);

  const canTraverseForward = (i: EdgeInfo): boolean => {
    if (i.rail !== 'rl') return true;
    // Ein durchströmtes Gerät darf auch mit RL-Rolle vorwärts durchlaufen werden
    // (Reihenpuffer, der im Vorlauf gezeichnet wurde) – Altdaten-Kompatibilität.
    return isOutPortOfPassThrough(i.source, i.edge.sourceHandle);
  };

  // ── Kunden-Baum (Kanten unterhalb der Einspeisekante) ─────────────────────
  const queue: { nodeId: string; portId: string | null }[] = [
    { nodeId: supply.edge.target, portId: supply.edge.targetHandle ?? null },
  ];
  const visited = new Set<string>([supply.edge.target]);
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const node = byId.get(cur.nodeId);
    if (!node) continue;
    const allowed = forwardOutHandles(node, cur.portId);
    if (allowed.length === 0) continue;
    for (const i of info) {
      if (i.edge.source !== cur.nodeId) continue;
      if (!allowed.includes(i.edge.sourceHandle ?? null)) continue;
      if (isPrimaryEdge(i.edge.id)) continue; // Primärkreis hat einen eigenen Volumenstrom
      if (!canTraverseForward(i)) {
        warnings.push(emptyWarn(
          'return-edge-in-supply-path',
          'Rücklaufleitung im Vorlaufpfad: Die Kante wird hydraulisch nicht durchlaufen.',
          [i.source.id, i.target.id], [i.edge.id]
        ));
        continue;
      }
      result.treeEdgeIds.add(i.edge.id);
      if (!visited.has(i.edge.target)) {
        visited.add(i.edge.target);
        queue.push({ nodeId: i.edge.target, portId: i.edge.targetHandle ?? null });
      }
    }
  }

  // ── VL-Kette oberhalb des Fahrers, bis zum speisenden Gerät ───────────────
  let lastDevice: HydraNode = driver;
  let lastPair: PortPair | null = pairWithInPort(driver, null);
  if (driver.type === 'pump') {
    let cursor = { nodeId: driver.id, portId: pairWithInPort(driver, null)?.inId ?? 'in' };
    for (let guard = 0; guard < 64; guard++) {
      const curNode = byId.get(cursor.nodeId);
      if (!curNode) break;
      const candidates = info.filter(i =>
        i.edge.target === cursor.nodeId &&
        matchesSpecificInPort(curNode, i.edge.targetHandle, cursor.portId)
      );
      const incoming = candidates.find(i => i.rail === 'vl') ?? candidates[0];
      if (!incoming || incoming.rail !== 'vl') break;
      if (incoming.source.type === 'source') break; // Mock-Quelle: rein optisch
      result.vlUpstreamEdgeIds.push(incoming.edge.id);
      const pair = pairWithOutPort(incoming.source, incoming.edge.sourceHandle);
      if (!pair) {
        // Gerät ohne Paar (z. B. Wärmeerzeuger): hier beginnt der Kreis
        lastDevice = incoming.source;
        lastPair = null;
        break;
      }
      lastDevice = incoming.source;
      lastPair = pair;
      cursor = { nodeId: incoming.source.id, portId: pair.inId };
    }
  }

  // ── RL-Senke des betrachteten Kreises ────────────────────────────────────
  if (driver.type === 'heat-generator') {
    result.rlSink = { nodeId: driver.id, portId: 'cold-in' };
  } else if (lastPair && lastDevice.type === 'buffer') {
    result.rlSink = { nodeId: lastDevice.id, portId: lastPair.inId };
  } else if (lastDevice.type === 'heat-generator') {
    result.rlSink = { nodeId: lastDevice.id, portId: 'cold-in' };
  }

  // ── RL-Kette: von der Senke rückwärts bis zum Kundenrücklauf ─────────────
  const reverseSteps: ChainStep[] = [];
  if (result.rlSink) {
    let cursor: { nodeId: string; portId: string } = { ...result.rlSink };
    for (let guard = 0; guard < 64; guard++) {
      const node = byId.get(cursor.nodeId);
      if (!node) break;
      const candidates = info.filter(i =>
        i.edge.target === cursor.nodeId && matchesSpecificInPort(node, i.edge.targetHandle, cursor.portId)
      );
      if (candidates.length === 0) {
        result.anchor = { ...cursor };
        break;
      }
      if (candidates.length > 1) {
        warnings.push(emptyWarn(
          'rl-chain-branched',
          'Rücklaufkette ist verzweigt; es wird nur der erste Zweig berücksichtigt.',
          [cursor.nodeId], candidates.map(c => c.edge.id)
        ));
      }
      const incoming = candidates.find(i => i.rail === 'rl') ?? candidates[0];
      if (incoming.source.type === 'source') break; // Mock-Quelle: rein optisch
      if (incoming.source.type === 'heat-generator' && node.type === 'heat-generator') break; // Kreis geschlossen
      const pair = pairWithOutPort(incoming.source, incoming.edge.sourceHandle);
      if (!pair) {
        // Kundenrücklauf: hier tritt der gemischte Rücklauf in die Kette ein
        result.anchor = { nodeId: incoming.source.id, portId: incoming.edge.sourceHandle ?? '' };
        break;
      }
      result.rlChainEdgeIds.push(incoming.edge.id);
      reverseSteps.push({ nodeId: incoming.source.id, type: incoming.source.type, outEdgeId: incoming.edge.id });
      cursor = { nodeId: incoming.source.id, portId: pair.inId };
    }
  }

  // Geräte der Kette in Strömungsrichtung (Anker → RL-Senke) und deren Zulaufkanten
  result.rlChain = reverseSteps.reverse();
  for (const step of result.rlChain) {
    const node = byId.get(step.nodeId);
    const outEdge = info.find(i => i.edge.id === step.outEdgeId);
    if (!node || !outEdge) continue;
    const pair = pairWithOutPort(node, outEdge.edge.sourceHandle);
    if (!pair) continue;
    const inEdge = info.find(i =>
      i.edge.target === step.nodeId && matchesSpecificInPort(node, i.edge.targetHandle, pair.inId)
    );
    step.inEdgeId = inEdge?.edge.id;
  }

  // ── Warnung: Volumenstrom-Parameter der Erzeugerpumpe wirkungslos ────────
  // In einem einzigen Kreislauf bestimmt das Rohrnetz den Volumenstrom; die
  // Volumenstrom-Vorgaben der Erzeugerpumpe werden ignoriert (siehe Plan Phase 15).
  if (
    genNode &&
    driver.type === 'pump' &&
    result.rlSink?.nodeId === genNode.id &&
    result.rlSink.portId === 'cold-in'
  ) {
    const gd = genNode.data as { pumpMode?: string };
    if (gd.pumpMode === 'constant' || gd.pumpMode === 'proportional') {
      warnings.push(emptyWarn(
        'generator-pump-params-ineffective',
        'Erzeugerpumpe im gleichen Kreislauf wie die Netzpumpe: ihre Volumenstrom-Vorgabe ' +
        'wirkt nicht, der Volumenstrom ergibt sich aus dem Rohrnetz.',
        [genNode.id], []
      ));
    }
  }

  // ── Warnungen: Reihenpuffer im Vorlauf gezeichnet ────────────────────────
  const supplyLineWarned = new Set<string>();
  for (const node of nodes) {
    if (node.type !== 'buffer') continue;
    const d = node.data as BufferData;
    if (d.topology !== 'series-return') continue;
    const inEdge = info.find(i => i.edge.target === node.id && matchesSpecificInPort(node, i.edge.targetHandle, 'in'));
    if (!inEdge) {
      // Gewollt: hier tritt der implizite Heizkreisrücklauf ein (Phase 15)
      result.implicitReturnPorts.push({ nodeId: node.id, portId: 'in' });
    }
    if (inEdge && (inEdge.edge.id === result.supplyEdgeId || result.treeEdgeIds.has(inEdge.edge.id))) {
      supplyLineWarned.add(node.id);
      warnings.push(emptyWarn(
        'series-buffer-in-supply-line',
        'Reihenpuffer (2-Anschluss) ist im Vorlauf gezeichnet. Fachlich gehört er in den Rücklauf ' +
        '(zwischen Heizkreisrücklauf und Erzeuger-Eingang).',
        [node.id], [inEdge.edge.id]
      ));
    }
  }

  // ── Warnung: Reihenpuffer nicht in den Rücklauf eingebunden ──────────────
  for (const node of nodes) {
    if (node.type !== 'buffer') continue;
    const d = node.data as BufferData;
    if (d.topology !== 'series-return') continue;
    if (supplyLineWarned.has(node.id)) continue; // bereits als Vorlauf-Einbau gemeldet
    const outEdge = info.find(i => i.edge.source === node.id && pairWithOutPort(node, i.edge.sourceHandle) !== null);
    const inChain = result.rlChain.some(s => s.nodeId === node.id);
    if (!outEdge) {
      warnings.push(emptyWarn(
        'series-buffer-not-in-return',
        'Reihenpuffer (2-Anschluss): Ausgang ist nicht angeschlossen – er ist nicht in den ' +
        'Rücklauf zwischen Heizkreis und Erzeuger eingebunden.',
        [node.id], []
      ));
    } else if (!inChain) {
      warnings.push(emptyWarn(
        'series-buffer-not-in-return',
        'Reihenpuffer (2-Anschluss) liegt nicht in der Rücklaufkette des betrachteten Kreises.',
        [node.id], [outEdge.edge.id]
      ));
    }
  }

  // ── Hinweis: impliziter Sekundärrücklauf am 4-Anschluss-Puffer ────────────
  for (const node of nodes) {
    if (node.type !== 'buffer') continue;
    const d = node.data as BufferData;
    if (d.topology !== 'parallel') continue;
    const fed = info.some(i => i.edge.target === node.id && i.edge.targetHandle === 'sec-bot');
    if (!fed && result.driverNodeId !== null) {
      result.implicitReturnPorts.push({ nodeId: node.id, portId: 'sec-bot' });
    }
  }

  // ── Warnung: Mischerkreis hinter einem Mischerkreis ───────────────────────
  // Der Solver behandelt nur eine Mischerebene; ein nachgeschalteter Mischer
  // wird wie eine einfache Durchleitung gerechnet.
  {
    const mixerIds = new Set(nodes.filter(n => n.type === 'mixer').map(n => n.id));
    if (mixerIds.size > 1) {
      const below = (start: string): Set<string> => {
        const seen = new Set<string>();
        const stack = [start];
        while (stack.length) {
          const cur = stack.pop()!;
          for (const i of info) {
            if (i.edge.source !== cur || !result.treeEdgeIds.has(i.edge.id)) continue;
            if (seen.has(i.edge.target)) continue;
            seen.add(i.edge.target);
            stack.push(i.edge.target);
          }
        }
        return seen;
      };
      for (const id of mixerIds) {
        const nested = [...below(id)].filter(x => mixerIds.has(x));
        for (const inner of nested) {
          warnings.push(emptyWarn(
            'mixer-nested',
            'Mischerkreis hinter einem Mischerkreis: Der nachgeschaltete Mischer wird ' +
            'nur als Durchleitung gerechnet (eine Mischerebene wird unterstützt).',
            [inner], []
          ));
        }
      }
    }
  }

  // ── Warnung: Erzeuger-Rücklauf nicht angeschlossen ───────────────────────
  const gen = nodes.find(n => n.type === 'heat-generator');
  if (gen) {
    const coldIn = info.find(i => i.edge.target === gen.id && i.edge.targetHandle === 'cold-in');
    if (!coldIn) {
      warnings.push(emptyWarn(
        'generator-cold-in-unconnected',
        'Wärmeerzeuger: Rücklauf (`cold-in`) ist nicht angeschlossen.',
        [gen.id], []
      ));
    }
  }

  return result;
}
