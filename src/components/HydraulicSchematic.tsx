/**
 * Druckbares Hydraulikschema: das Rohrnetz der Zeichenfläche als SVG
 * (Vektorgrafik, schwarz-weiß-tauglich) mit den Werten des statischen Abgleichs
 * an Geräten und Leitungen.
 */
import type { HydraulicResult } from '../engine/hydraulics';
import type {
  HydraNode, PipeEdgeData, PipeData, RadiatorData, PumpData, HeatGeneratorData, MixerData, SourceData,
} from '../types';
import { isFloorHeating } from '../engine/floorHeating';
import { roomNameOf } from '../engine/rooms';
import { formatValveSetting, getValveInsert } from '../utils/valveInserts';
import { getFitting, fittingMaxSetting, formatFittingSetting } from '../utils/fittings';

interface Props {
  nodes: HydraNode[];
  edges: PipeEdgeData[];
  hydraulics?: HydraulicResult;
  /** Raumtemperatur im Gleichgewicht und Soll je Heizfläche (für die Statusfarbe). */
  roomStatus?: Map<string, { eq?: number; target: number }>;
}

/** Farben je Gerätetyp wie auf der Zeichenfläche (Kopf, Fläche, Rand). */
const NODE_COLORS: Record<string, { head: string; body: string; border: string; text: string }> = {
  source:          { head: '#3b82f6', body: '#eff6ff', border: '#2563eb', text: '#fff' },
  pump:            { head: '#f97316', body: '#fff7ed', border: '#ea580c', text: '#fff' },
  'heat-generator':{ head: '#ea580c', body: '#fff7ed', border: '#c2410c', text: '#fff' },
  buffer:          { head: '#0891b2', body: '#ecfeff', border: '#0e7490', text: '#fff' },
  'flow-bypass':   { head: '#0d9488', body: '#f0fdfa', border: '#0f766e', text: '#fff' },
  mixer:           { head: '#8b5cf6', body: '#f5f3ff', border: '#7c3aed', text: '#fff' },
  radiator:        { head: '#ef4444', body: '#fef2f2', border: '#dc2626', text: '#fff' },
  floor:           { head: '#f97316', body: '#fff7ed', border: '#ea580c', text: '#fff' },
  tee:             { head: '#f3f4f6', body: '#f3f4f6', border: '#4b5563', text: '#111827' },
};

/** Status der Raumtemperatur: unterversorgt / passt / überversorgt. */
const STATUS = {
  low:  { color: '#2563eb', label: 'unterversorgt' },
  ok:   { color: '#16a34a', label: 'Soll erreicht' },
  high: { color: '#dc2626', label: 'überversorgt' },
};
function statusOf(s?: { eq?: number; target: number }) {
  if (s?.eq == null) return undefined;
  return s.eq < s.target - 0.5 ? STATUS.low : s.eq > s.target + 0.5 ? STATUS.high : STATUS.ok;
}

/** Vorlauffarbe nach Temperatur: 25 °C orange-gelb … 75 °C dunkelrot. */
function supplyColor(t: number): string {
  const x = Math.min(1, Math.max(0, (t - 25) / 50));
  const stops = [[245, 158, 11], [234, 88, 12], [220, 38, 38], [153, 27, 27]];
  const p = x * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(p)), f = p - i;
  const c = stops[i].map((v, k) => Math.round(v + (stops[i + 1][k] - v) * f));
  return `rgb(${c.join(',')})`;
}
/** Rücklauffarbe nach Temperatur: 20 °C hellblau … 60 °C dunkelblau-violett. */
function returnColor(t: number): string {
  const x = Math.min(1, Math.max(0, (t - 20) / 40));
  const a = [56, 189, 248], b = [67, 56, 202];
  return `rgb(${a.map((v, k) => Math.round(v + (b[k] - v) * x)).join(',')})`;
}

const DEFAULT_W = 170;
const DEFAULT_H = 100;
const LINE_H = 12;
const fmt = (v: number, d = 1) => v.toFixed(d).replace('.', ',');

const KIND_LABEL: Record<string, string> = {
  source: 'Wärmequelle', pump: 'Pumpe', tee: 'Verteiler', radiator: 'Heizfläche',
  'heat-generator': 'Wärmeerzeuger', buffer: 'Pufferspeicher', 'flow-bypass': 'Überströmventil', mixer: 'Mischerkreis',
};

function size(n: HydraNode): { w: number; h: number } {
  const m = (n as { measured?: { width?: number; height?: number } }).measured;
  const w = m?.width ?? (n as { width?: number }).width ?? DEFAULT_W;
  const h = m?.height ?? (n as { height?: number }).height ?? DEFAULT_H;
  return { w, h };
}

/** Textzeilen eines Geräts (ohne Titel). */
function nodeLines(n: HydraNode, h?: HydraulicResult): string[] {
  const rf = h?.radiatorFlows.find(r => r.nodeId === n.id);
  switch (n.type) {
    case 'radiator': {
      const d = n.data as RadiatorData;
      const ins = getValveInsert(d.valveType);
      const room = roomNameOf(d);
      const lines = [
        ...(room ? [`Raum ${room}`] : []),
        ...(!isFloorHeating(d) && !d.catalog && d.designation?.trim() ? [d.designation.trim()] : []),
        isFloorHeating(d) ? `FBH ${fmt(d.floorArea ?? 0)} m² · VA ${d.pipeSpacingCm ?? 15}` : `${Math.round(d.nominalPower)} W${d.catalog ? ` · Typ ${d.catalog.type} ${d.catalog.heightMm}×${d.catalog.lengthMm}` : ''}`,
        ins ? `${ins.name}${ins.presetCount > 1 ? ` / ${formatValveSetting(ins, d.valvePreset, d.valveFlowSettingLpm)}` : ''}` : `kVs ${d.kVs}`,
      ];
      const ls = getFitting(d.lockshield?.type);
      if (ls) lines.push(`RL ${ls.name.replace(/^(Heimeier|Danfoss) /, '')} ${formatFittingSetting(d.lockshield?.setting ?? fittingMaxSetting(ls))}`);
      if (rf) lines.push(`${fmt(rf.flowM3h * 1000, 0)} l/h · ${Math.round(rf.heatW ?? 0)} W`);
      if (rf?.returnTemp != null) lines.push(`RL ${fmt(rf.returnTemp)} °C · Δp ${fmt(rf.availablePressurePa / 100, 0)} mbar`);
      return lines;
    }
    case 'pump': {
      const d = n.data as PumpData;
      return [
        d.mode === 'constant-pressure' ? `Δp konst. ${fmt(d.constantPressure / 100, 0)} mbar` : d.mode,
        h ? `${fmt(h.totalFlowM3h * 1000, 0)} l/h · ${fmt(h.pumpPressurePa / 100, 0)} mbar` : '',
      ].filter(Boolean);
    }
    case 'heat-generator': {
      const d = n.data as HeatGeneratorData;
      return [`${fmt(d.maxPower / 1000)} kW · Soll ${fmt(d.targetTemp)} °C`,
        h ? `${fmt((h.primaryFlowM3h ?? h.totalFlowM3h) * 1000, 0)} l/h` : ''].filter(Boolean);
    }
    case 'source':
      return [`VL ${fmt((n.data as SourceData).supplyTemp ?? 0)} °C`];
    case 'mixer': {
      const d = n.data as MixerData;
      const m = h?.mixers?.find(x => x.nodeId === n.id);
      return [`Soll ${fmt(d.targetTemp)} °C`, m ? `${fmt(m.secondaryFlowM3h * 1000, 0)} l/h · ${Math.round(m.heatW)} W` : ''].filter(Boolean);
    }
    default:
      return [];
  }
}

function clip(text: string, widthPx: number, charPx: number): string {
  const max = Math.max(4, Math.floor(widthPx / charPx));
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
}

export function HydraulicSchematic({ nodes, edges, hydraulics, roomStatus }: Props) {
  if (nodes.length === 0) return null;
  // Breite und Position wie auf der Zeichenfläche, Höhe nach Textinhalt
  // (die Bildschirmknoten enthalten Grafiken, die hier entfallen).
  const linesById = new Map(nodes.map(n => [n.id, nodeLines(n, hydraulics)]));
  const boxes = new Map(nodes.map(n => {
    const { w, h } = size(n);
    const extra = roomStatus?.get(n.id)?.eq != null ? 1 : 0;
    const content = n.type === 'tee' ? h : 22 + (linesById.get(n.id)!.length + extra) * LINE_H;
    return [n.id, { x: n.position.x, y: n.position.y, w, h: Math.min(Math.max(h, 28), Math.max(28, content)) }];
  }));
  const xs = [...boxes.values()].flatMap(b => [b.x, b.x + b.w]);
  const ys = [...boxes.values()].flatMap(b => [b.y, b.y + b.h]);
  const pad = 40;
  const minX = Math.min(...xs) - pad, minY = Math.min(...ys) - pad;
  const width = Math.max(...xs) - minX + pad, height = Math.max(...ys) - minY + pad;

  const center = (id: string) => {
    const b = boxes.get(id);
    return b ? { x: b.x + b.w / 2, y: b.y + b.h / 2 } : undefined;
  };
  const rail = (id: string) => hydraulics?.railByEdge?.get(id) ?? 'both';

  // Wassertemperaturen je Leitung: Vorlauf der versorgten Heizflächen (hinter
  // einem Mischer die Mischtemperatur), Rücklauf als volumenstromgewichtetes Mittel.
  const flowById = new Map((hydraulics?.radiatorFlows ?? []).map(r => [r.nodeId, r]));
  const netSupply = hydraulics?.supplyTempUsed ?? 60;
  const edgeTemps = (edgeId: string) => {
    const leaves = (hydraulics?.edgeLeaves?.get(edgeId) ?? []).map(id => flowById.get(id)).filter(r => r != null);
    if (leaves.length === 0) return { vl: netSupply, rl: undefined as number | undefined };
    const vl = Math.max(...leaves.map(r => r.supplyTemp ?? netSupply));
    const q = leaves.reduce((s, r) => s + r.flowM3h, 0);
    const rl = q > 0 ? leaves.reduce((s, r) => s + r.flowM3h * (r.returnTemp ?? vl), 0) / q : undefined;
    return { vl, rl };
  };

  return (
    <svg viewBox={`${minX} ${minY} ${width} ${height}`} width="100%" style={{ maxHeight: '165mm' }}
      xmlns="http://www.w3.org/2000/svg" fontFamily="Arial, Helvetica, sans-serif">
      {/* Leitungen unter den Geräten: Vor- und Rücklauf als Linienpaar */}
      {edges.map(e => {
        const a = center(e.source), b = center(e.target);
        if (!a || !b) return null;
        const r = rail(e.id);
        const { vl, rl } = edgeTemps(e.id);
        const vlColor = supplyColor(vl), rlColor = returnColor(rl ?? 30);
        const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        const ox = (-(b.y - a.y) / len) * 2.6, oy = ((b.x - a.x) / len) * 2.6;
        if (r === 'vl') return <line key={e.id} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={vlColor} strokeWidth={3} />;
        if (r === 'rl') return <line key={e.id} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={rlColor} strokeWidth={3} strokeDasharray="7 3" />;
        return (
          <g key={e.id}>
            <line x1={a.x - ox} y1={a.y - oy} x2={b.x - ox} y2={b.y - oy} stroke={vlColor} strokeWidth={2.6} />
            <line x1={a.x + ox} y1={a.y + oy} x2={b.x + ox} y2={b.y + oy} stroke={rlColor} strokeWidth={2.6} strokeDasharray="7 3" />
          </g>
        );
      })}
      {/* Geräte */}
      {nodes.map(n => {
        const b = boxes.get(n.id)!;
        const title = String((n.data as { label?: string }).label ?? KIND_LABEL[n.type ?? ''] ?? n.id);
        const lines = linesById.get(n.id)!;
        const small = n.type === 'tee';
        const kind = n.type === 'radiator' && isFloorHeating(n.data as RadiatorData) ? 'floor' : (n.type ?? 'tee');
        const c = NODE_COLORS[kind] ?? NODE_COLORS.tee;
        const rs = roomStatus?.get(n.id);
        const st = statusOf(rs);
        return (
          <g key={n.id}>
            <rect x={b.x} y={b.y} width={b.w} height={b.h} rx={6} fill={c.body} stroke={c.border} strokeWidth={1.4} />
            {!small && <path d={`M${b.x} ${b.y + 16} V${b.y + 6} a6 6 0 0 1 6 -6 H${b.x + b.w - 6} a6 6 0 0 1 6 6 V${b.y + 16} Z`} fill={c.head} />}
            <text x={b.x + b.w / 2} y={b.y + (small ? b.h / 2 + 4 : 12)} fontSize={10.5} fontWeight="bold" textAnchor="middle" fill={c.text}>
              {clip(title, b.w - 6, 6.2)}
            </text>
            {!small && lines.map((t, i) => (
              <text key={i} x={b.x + b.w / 2} y={b.y + 28 + i * LINE_H} fontSize={9.5} textAnchor="middle" fill="#111827">
                {clip(t, b.w - 6, 5.4)}
              </text>
            ))}
            {st && rs?.eq != null && (
              <g>
                <circle cx={b.x + 10} cy={b.y + 24 + lines.length * LINE_H} r={4} fill={st.color} />
                <text x={b.x + b.w / 2} y={b.y + 28 + lines.length * LINE_H} fontSize={9.5} fontWeight="bold" textAnchor="middle" fill={st.color}>
                  Raum {fmt(rs.eq)} °C (Soll {fmt(rs.target)})
                </text>
              </g>
            )}
          </g>
        );
      })}
      {/* Leitungsbeschriftung über allem */}
      {edges.map(e => {
        const a = center(e.source), b = center(e.target);
        if (!a || !b) return null;
        const pd = e.data as PipeData | undefined;
        if (!pd) return null;
        const flow = hydraulics?.edgeFlows.get(e.id);
        const f = getFitting(pd.balancingValve?.type);
        const parts = [
          `${fmt(pd.length, pd.length % 1 ? 1 : 0)} m DN${pd.innerDiameter}`,
          flow != null ? `${fmt(flow * 1000, 0)} l/h` : '',
          f ? `⊗ ${f.name.replace(/^(IMI TA|Oventrop) /, '').replace(/ \(.*\)$/, '')} ${formatFittingSetting(pd.balancingValve?.setting ?? fittingMaxSetting(f))}` : '',
        ].filter(Boolean);
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        const w = Math.max(...parts.map(p => p.length)) * 5.2 + 8;
        return (
          <g key={`l-${e.id}`}>
            <rect x={mx - w / 2} y={my - 7} width={w} height={parts.length * 11 + 3} fill="#fff" opacity={0.92} rx={2} stroke="#d1d5db" strokeWidth={0.5} />
            {parts.map((p, i) => (
              <text key={i} x={mx} y={my + 2 + i * 11} fontSize={9} textAnchor="middle" fill={p.startsWith('⊗') ? '#047857' : '#374151'} fontWeight={p.startsWith('⊗') ? 'bold' : undefined}>{p}</text>
            ))}
          </g>
        );
      })}
    </svg>
  );
}

/** Legende zum farbigen Schema (HTML, unter dem SVG). */
export function SchematicLegend() {
  const grad = (fn: (t: number) => string, from: number, to: number) =>
    `linear-gradient(to right, ${[0, 0.25, 0.5, 0.75, 1].map(x => fn(from + (to - from) * x)).join(', ')})`;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-5 gap-y-1 text-[8.5px] text-gray-700">
      <span className="flex items-center gap-1">
        <span className="inline-block h-[3px] w-16" style={{ background: grad(supplyColor, 25, 75) }} />
        Vorlauf 25 … 75 °C
      </span>
      <span className="flex items-center gap-1">
        <span className="inline-block h-[3px] w-16" style={{ background: grad(returnColor, 20, 60) }} />
        Rücklauf 20 … 60 °C (gestrichelt)
      </span>
      {Object.values(STATUS).map(s => (
        <span key={s.label} className="flex items-center gap-1">
          <span className="inline-block h-2 w-2 rounded-full" style={{ background: s.color }} />{s.label}
        </span>
      ))}
      <span className="flex items-center gap-1"><b className="text-emerald-700">⊗</b> Strangregulierventil</span>
    </div>
  );
}
