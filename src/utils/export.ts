import type { SimulationResult } from '../engine/simulation';
import type {
  HydraNode, PipeEdgeData, GlobalParams,
  BufferSourceData, BufferData, HeatGeneratorData,
} from '../types';

function triggerDownload(content: string, filename: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function exportSimulationCSV(result: SimulationResult): void {
  if (result.length === 0) return;

  const rads = result[0].radiators.map(r => r.label);
  const hasBuffer = result[0].buffer !== undefined;

  const headers = [
    't_min',
    'gesamt_m3h',
    ...rads.flatMap(l => [
      `${l}_raum_C`,
      `${l}_RL_C`,
      `${l}_strom_m3h`,
      `${l}_leistung_W`,
      `${l}_ventil_pct`,
    ]),
    ...(hasBuffer ? ['puffer_oben_C', 'puffer_unten_C', 'erzeuger_kW', 'erzeuger_VL_C', 'erzeuger_RL_C', 'erzeuger_m3h'] : []),
  ];

  const rows = result.map(d => {
    const cols = [
      (d.time / 60).toFixed(2),
      d.totalFlowM3h.toFixed(4),
      ...d.radiators.flatMap(r => [
        r.roomTemp.toFixed(2),
        r.returnTemp.toFixed(2),
        r.flowM3h.toFixed(4),
        r.heatW.toFixed(1),
        (r.valvePos * 100).toFixed(1),
      ]),
    ];
    if (hasBuffer && d.buffer) {
      cols.push(
        d.buffer.topTemp.toFixed(1),
        d.buffer.bottomTemp.toFixed(1),
        (d.buffer.generatorPowerW / 1000).toFixed(2),
        d.buffer.generatorSupplyTemp != null ? d.buffer.generatorSupplyTemp.toFixed(1) : '',
        d.buffer.generatorReturnTemp != null ? d.buffer.generatorReturnTemp.toFixed(1) : '',
        d.buffer.generatorFlowM3h != null ? d.buffer.generatorFlowM3h.toFixed(4) : '',
      );
    }
    return cols.join(',');
  });

  triggerDownload(
    [headers.join(','), ...rows].join('\n'),
    `hydra-sim-${new Date().toISOString().slice(0, 10)}.csv`,
    'text/csv;charset=utf-8',
  );
}

export interface NetworkExport {
  version: 1;
  /** Projektname – wird in der Titelleiste angezeigt und mitgespeichert. */
  name?: string;
  nodes: HydraNode[];
  edges: PipeEdgeData[];
  globalParams: GlobalParams;
}

/**
 * Dateiname (ohne Endung) aus dem Projektnamen ableiten.
 * Ohne Namen wird das Datum verwendet.
 */
export function projectFileBase(name?: string): string {
  const umlauts: Record<string, string> = { ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss', Ä: 'ae', Ö: 'oe', Ü: 'ue' };
  const slug = (name ?? '')
    .replace(/[äöüßÄÖÜ]/g, m => umlauts[m] ?? m)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug ? `hydra-sim-${slug}` : `hydra-sim-netz-${new Date().toISOString().slice(0, 10)}`;
}

export function exportNetworkJSON(
  nodes: HydraNode[],
  edges: PipeEdgeData[],
  globalParams: GlobalParams,
  name?: string,
): void {
  const payload: NetworkExport = { version: 1, ...(name ? { name } : {}), nodes, edges, globalParams };
  triggerDownload(
    JSON.stringify(payload, null, 2),
    `${projectFileBase(name)}.json`,
    'application/json',
  );
}

export function parseNetworkJSON(json: string): NetworkExport | null {
  try {
    const d = JSON.parse(json) as NetworkExport;
    if (!Array.isArray(d.nodes) || !Array.isArray(d.edges)) return null;
    return d;
  } catch {
    return null;
  }
}

/**
 * Migrate legacy buffer-source nodes to separate buffer + heat-generator nodes.
 * Safe to call multiple times; already-migrated networks pass through unchanged.
 */
export function migrateNetwork(
  nodes: HydraNode[],
  edges: PipeEdgeData[]
): { nodes: HydraNode[]; edges: PipeEdgeData[] } {
  const legacyNodes = nodes.filter(n => n.type === 'buffer-source');
  if (legacyNodes.length === 0) return { nodes, edges };

  let idBase = Date.now();
  const newNodes: HydraNode[] = nodes.filter(n => n.type !== 'buffer-source');
  const newEdges: PipeEdgeData[] = [...edges];

  for (const legacy of legacyNodes) {
    const d = legacy.data as BufferSourceData;
    const bufId  = `buffer-${++idBase}`;
    const genId  = `heat-generator-${++idBase}`;

    // New buffer node (parallel topology)
    const bufNode: HydraNode = {
      id: bufId,
      type: 'buffer' as const,
      position: legacy.position,
      data: {
        label: d.label,
        description: (d as any).description,
        topology: 'parallel',
        bufferVolume: d.bufferVolume,
        bufferLayers: d.bufferLayers,
        bufferInitTemp: d.bufferInitTemp,
        bufferHeatLoss: d.bufferHeatLoss,
        turbulenceFactor: d.turbulenceFactor,
      } as BufferData & Record<string, unknown>,
    };

    // New heat-generator node (placed to the left of the buffer)
    const genNode: HydraNode = {
      id: genId,
      type: 'heat-generator' as const,
      position: { x: legacy.position.x - 180, y: legacy.position.y },
      data: {
        label: 'Wärmeerzeuger',
        mode: d.generatorMode === 'on-off' ? 'on-off' : 'constant',
        maxPower: d.generatorPower,
        minPower: d.generatorMinPower ?? 0,
        targetTemp: d.generatorOffTemp ?? 65,
        proportionalBand: 5,
        sensor: { type: 'buffer-layer', layerIndex: (d.bufferLayers ?? 10) - 1 },
        onTemp: d.generatorOnTemp ?? 55,
        offTemp: d.generatorOffTemp ?? 65,
        pumpMode: 'constant',
        pumpMinFlow: d.primaryFlow * 0.3,
        pumpMaxFlow: d.primaryFlow,
        pumpConstantFlow: d.primaryFlow,
        integralTime: 120,
        lockoutPeriods: [],
      } as HeatGeneratorData & Record<string, unknown>,
    };

    newNodes.push(bufNode, genNode);

    // Edge: generator hot-out → buffer prim-top
    newEdges.push({
      id: `pipe-gen-top-${++idBase}`,
      source: genId,
      sourceHandle: 'hot-out',
      target: bufId,
      targetHandle: 'prim-top',
      type: 'pipe',
      data: { innerDiameter: 22, length: 1 },
    });

    // Edge: buffer prim-bot → generator cold-in
    newEdges.push({
      id: `pipe-gen-bot-${++idBase}`,
      source: bufId,
      sourceHandle: 'prim-bot',
      target: genId,
      targetHandle: 'cold-in',
      type: 'pipe',
      data: { innerDiameter: 22, length: 1 },
    });

    // Re-target edges that were connected to the old buffer-source node
    for (const e of newEdges) {
      if (e.source === legacy.id) {
        (e as any).source = bufId;
        (e as any).sourceHandle = 'sec-top';
      }
      if (e.target === legacy.id) {
        (e as any).target = bufId;
        (e as any).targetHandle = 'sec-bot';
      }
    }
  }

  return { nodes: newNodes, edges: newEdges };
}

/**
 * Encodes the complete application state to a Base64 URL-safe string.
 * Uses compression via native browser API if available.
 */
export async function encodeStateToUrl(payload: NetworkExport): Promise<string> {
  const json = JSON.stringify(payload);
  const encoder = new TextEncoder();
  const data = encoder.encode(json);

  try {
    // Try to compress using the browser's Compression API
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(data);
        controller.close();
      },
    });

    const compressedStream = stream.pipeThrough(new CompressionStream('gzip'));
    const response = new Response(compressedStream);
    const buffer = await response.arrayBuffer();
    const uint8 = new Uint8Array(buffer);
    const binary = String.fromCharCode.apply(null, Array.from(uint8) as number[]);
    const base64 = btoa(binary);
    return 'z:' + base64; // 'z:' prefix indicates gzip compression
  } catch {
    // Fallback: Just use Base64 without compression
    const binary = String.fromCharCode.apply(null, Array.from(data) as number[]);
    const base64 = btoa(binary);
    return 'b:' + base64; // 'b:' prefix indicates plain Base64
  }
}

/**
 * Decodes a state string (from URL) back to NetworkExport.
 * Handles both compressed (gzip) and plain Base64 formats.
 */
export async function decodeStateFromUrl(encoded: string): Promise<NetworkExport | null> {
  try {
    if (encoded.startsWith('z:')) {
      // Compressed with gzip
      const base64 = encoded.slice(2);
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }

      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        },
      });

      const decompressedStream = stream.pipeThrough(new DecompressionStream('gzip'));
      const response = new Response(decompressedStream);
      const decompressed = await response.text();
      const d = JSON.parse(decompressed) as NetworkExport;
      if (!Array.isArray(d.nodes) || !Array.isArray(d.edges)) return null;
      return d;
    } else if (encoded.startsWith('b:')) {
      // Plain Base64
      const base64 = encoded.slice(2);
      const json = atob(base64);
      const d = JSON.parse(json) as NetworkExport;
      if (!Array.isArray(d.nodes) || !Array.isArray(d.edges)) return null;
      return d;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Generates a shareable URL with the current state encoded in the hash.
 */
export function getShareLink(encoded: string): string {
  const baseUrl = window.location.origin + window.location.pathname;
  return `${baseUrl}#state=${encodeURIComponent(encoded)}`;
}

/**
 * Reads state from URL hash if present.
 */
export function getStateFromUrlHash(): string | null {
  if (typeof window === 'undefined') return null;
  const hash = window.location.hash;
  const match = hash.match(/[#&]state=([^&]*)/);
  return match ? decodeURIComponent(match[1]) : null;
}
