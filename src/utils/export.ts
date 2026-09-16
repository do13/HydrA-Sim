import type { SimulationResult } from '../engine/simulation';
import type { HydraNode, PipeEdgeData, GlobalParams } from '../types';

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
    ...(hasBuffer ? ['puffer_oben_C', 'puffer_unten_C', 'erzeuger_kW'] : []),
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
  nodes: HydraNode[];
  edges: PipeEdgeData[];
  globalParams: GlobalParams;
}

export function exportNetworkJSON(
  nodes: HydraNode[],
  edges: PipeEdgeData[],
  globalParams: GlobalParams,
): void {
  const payload: NetworkExport = { version: 1, nodes, edges, globalParams };
  triggerDownload(
    JSON.stringify(payload, null, 2),
    `hydra-sim-netz-${new Date().toISOString().slice(0, 10)}.json`,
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
