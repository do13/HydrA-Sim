import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip,
  Legend, ResponsiveContainer, ComposedChart,
  ReferenceArea,
} from 'recharts';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SimulationResult, EnergyBalance } from '../engine/simulation';
import type { HydraNode, GlobalParams } from '../types';
import { exportSimulationCSV } from '../utils/export';
import { EnergyReport } from './EnergyReport';

const PALETTE = ['#ef4444', '#3b82f6', '#22c55e', '#f59e0b', '#8b5cf6', '#06b6d4', '#ec4899'];

/** Spalten des Pufferschicht-Bildes (Zeitauflösung). */
const LAYER_GRID_COLUMNS = 64;

interface ChartsProps {
  result: SimulationResult;
  truncated: boolean;
  selectedTimeIdx: number | null;
  onTimeSelect: (idx: number) => void;
  onClose: () => void;
  nodes?: HydraNode[];
  globalParams?: GlobalParams;
  balance?: EnergyBalance | null;
  /** Panelhöhe in Pixel (per Ziehgriff veränderbar). */
  height: number;
  onResize: (height: number) => void;
  /** Großansicht über die ganze Fensterhöhe. */
  expanded: boolean;
  onToggleExpanded: () => void;
}

interface TooltipPayloadItem {
  name: string;
  value: number;
  color: string;
}

function HydraTooltip({ active, payload, label, unit }: {
  active?: boolean;
  payload?: TooltipPayloadItem[];
  label?: number;
  unit: string;
}) {
  if (!active || !payload || payload.length === 0) return null;
  return (
    <div className="bg-white border border-gray-200 rounded shadow-md px-2 py-1.5 text-xs">
      <div className="text-gray-500 mb-1">t = {label} min</div>
      {payload.map(p => (
        <div key={p.name} className="flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-full shrink-0" style={{ background: p.color }} />
          <span className="text-gray-700 truncate max-w-[120px]">{p.name}</span>
          <span className="ml-auto font-medium tabular-nums">
            {typeof p.value === 'number' ? p.value.toFixed(unit === 'W' ? 0 : 2) : p.value} {unit}
          </span>
        </div>
      ))}
    </div>
  );
}

/**
 * Hülle: Hooks dürfen nicht hinter einem frühen `return` stehen, deshalb wird
 * erst hier auf leere Ergebnisse geprüft und sonst die eigentliche Ansicht
 * gerendert. `memo` verhindert Neu-Rendern, wenn nur der Canvas sich ändert.
 */
export const Charts = memo(function Charts(props: ChartsProps) {
  if (props.result.length === 0) return null;
  return <ChartsView {...props} />;
});

function ChartsView({
  result, truncated, selectedTimeIdx, onTimeSelect, onClose,
  nodes = [], globalParams, balance, height, onResize, expanded, onToggleExpanded,
}: ChartsProps) {
  const [activeTab, setActiveTab] = useState<'charts' | 'energy'>('charts');

  // Slider: die Anzeige folgt sofort, die teure Neuberechnung (Canvas + Charts)
  // höchstens einmal pro Frame. Während des Ziehens führt `dragIdx`, danach
  // folgt der Regler wieder der Auswahl aus den Diagrammen.
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const pendingRef = useRef<number | null>(null);
  useEffect(() => () => { if (rafRef.current != null) cancelAnimationFrame(rafRef.current); }, []);
  const sliderValue = dragIdx ?? (selectedTimeIdx ?? 0);
  const commitIdx = useCallback((idx: number) => {
    setDragIdx(idx);
    pendingRef.current = idx;
    if (rafRef.current != null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      if (pendingRef.current != null) onTimeSelect(pendingRef.current);
      setDragIdx(null);
    });
  }, [onTimeSelect]);

  // ── Datensätze ───────────────────────────────────────────────────────────
  // Nur neu berechnen, wenn sich das Simulationsergebnis ändert – nicht bei
  // jedem Slider-Schritt oder Knoten-Drag (das war der Hauptbremsklotz).
  const ds = useMemo(() => {
    const radiators = result[0].radiators.map(r => ({ nodeId: r.nodeId, label: r.label }));
    const bypasses = result[0].bypasses?.map(b => ({ nodeId: b.nodeId, label: b.label })) ?? [];
    const hasBuffer = result[0].buffer !== undefined;
    const hasGenerator = hasBuffer && result.some(d => d.buffer?.generatorPowerW !== undefined);
    const nBufferLayers = hasBuffer ? (result[0].buffer!.layerTemps?.length ?? 0) : 0;

    const step = Math.max(1, Math.floor(result.length / 400));
    const visible = result.filter((_, i) => i % step === 0 || i === result.length - 1);

    const roomData = visible.map(d => ({
      t: +(d.time / 60).toFixed(1),
      ...Object.fromEntries(d.radiators.map(r => [r.nodeId, +r.roomTemp.toFixed(2)])),
    }));
    const rlData = visible.map(d => ({
      t: +(d.time / 60).toFixed(1),
      ...Object.fromEntries(d.radiators.map(r => [r.nodeId, +r.returnTemp.toFixed(2)])),
    }));
    const flowData = visible.map(d => ({
      t: +(d.time / 60).toFixed(1),
      ...Object.fromEntries(d.radiators.map(r => [r.nodeId, +r.flowM3h.toFixed(4)])),
      ...Object.fromEntries((d.bypasses ?? []).map(b => [b.nodeId, +b.flowM3h.toFixed(4)])),
      __total: +d.totalFlowM3h.toFixed(4),
      ...(d.buffer?.generatorFlowM3h != null ? { __gen: +d.buffer.generatorFlowM3h.toFixed(4) } : {}),
    }));
    const heatData = visible.map(d => ({
      t: +(d.time / 60).toFixed(1),
      ...Object.fromEntries(d.radiators.map(r => [r.nodeId, +r.heatW.toFixed(1)])),
    }));

    // Fußbodenheizung (Estrich, Oberfläche) und Mischerkreise (Mischtemperatur)
    const floors = result[0].radiators
      .map((r, i) => ({ nodeId: r.nodeId, label: r.label, index: i, has: r.screedTemp !== undefined }))
      .filter(r => r.has);
    const mixers = result[0].mixers?.map(m => ({ nodeId: m.nodeId, label: m.label })) ?? [];
    const hasFloorPanel = floors.length > 0 || mixers.length > 0;
    const floorData = hasFloorPanel ? visible.map(d => {
      const row: Record<string, number> = { t: +(d.time / 60).toFixed(1) };
      for (const r of d.radiators) {
        if (r.screedTemp !== undefined) row[`${r.nodeId}__s`] = +r.screedTemp.toFixed(2);
        if (r.surfaceTemp !== undefined) row[`${r.nodeId}__f`] = +r.surfaceTemp.toFixed(2);
      }
      for (const m of d.mixers ?? []) row[`${m.nodeId}__mix`] = +m.supplyTemp.toFixed(2);
      return row;
    }) : [];
    const roomHeatData = hasFloorPanel ? visible.map(d => ({
      t: +(d.time / 60).toFixed(1),
      ...Object.fromEntries(d.radiators.map(r => [r.nodeId, +(r.roomHeatW ?? r.heatW).toFixed(1)])),
    })) : [];
    const bufData = hasBuffer ? visible.map(d => {
      // Heizkreis-Rücklauf (volumengewichteter Mischwert der Heizkörper)
      const totalQ = d.radiators.reduce((s, r) => s + r.flowM3h, 0);
      const circuitReturn = totalQ > 1e-9
        ? d.radiators.reduce((s, r) => s + r.returnTemp * r.flowM3h, 0) / totalQ
        : (d.buffer?.sensorTemp ?? 0);
      const b = d.buffer!;
      return {
        t: +(d.time / 60).toFixed(1),
        top: +(b.topTemp.toFixed(1)),
        bot: +(b.bottomTemp.toFixed(1)),
        gen: +(b.generatorPowerW / 1000).toFixed(2),
        pct: +(b.generatorPowerPercent ?? 0).toFixed(1),
        sensor: b.sensorTemp != null ? +b.sensorTemp.toFixed(1) : undefined,
        // Erzeuger-Vor-/Rücklauf (Primärseite), nicht der Heizkreisrücklauf!
        vl: b.generatorSupplyTemp != null ? +b.generatorSupplyTemp.toFixed(1) : undefined,
        rl: b.generatorReturnTemp != null ? +b.generatorReturnTemp.toFixed(1) : undefined,
        circuitRl: +circuitReturn.toFixed(1),
        locked: b.lockoutActive ? 1 : 0,
        defrostPhase: b.defrostPhase,
      };
    }) : [];

    // Pufferschichten als Raster (Zeilen = Schichten, Spalten = Zeit) für das
    // Zeit-Temperaturbild – deutlich lesbarer und schneller als 10 Linien.
    const gridStep = Math.max(1, Math.floor(result.length / LAYER_GRID_COLUMNS));
    const layerGrid = nBufferLayers > 0
      ? result
          .filter((_, i) => i % gridStep === 0 || i === result.length - 1)
          .map(d => ({ t: d.time / 60, temps: d.buffer?.layerTemps ?? [] }))
      : [];

    // Sperrzeiten und Abtauphasen als zusammenhängende Bereiche
    const buildAreas = (pred: (pt: typeof bufData[number]) => boolean) => {
      const out: { t1: number; t2: number }[] = [];
      let start: number | null = null;
      for (const pt of bufData) {
        if (pred(pt) && start === null) start = pt.t;
        if (!pred(pt) && start !== null) { out.push({ t1: start, t2: pt.t }); start = null; }
      }
      if (start !== null && bufData.length > 0) {
        out.push({ t1: start, t2: bufData[bufData.length - 1].t });
      }
      return out;
    };
    const lockoutAreas = buildAreas(pt => !!pt.locked);
    const defrostPauseAreas = buildAreas(
      pt => pt.defrostPhase === 'pause-before' || pt.defrostPhase === 'pause-after');
    const defrostExtractAreas = buildAreas(pt => pt.defrostPhase === 'extract');

    return {
      radiators, bypasses, hasBuffer, hasGenerator, nBufferLayers, visible,
      roomData, rlData, flowData, heatData, bufData, layerGrid,
      floors, mixers, hasFloorPanel, floorData, roomHeatData,
      lockoutAreas, defrostPauseAreas, defrostExtractAreas,
    };
  }, [result]);

  const {
    radiators, bypasses, hasBuffer, hasGenerator, nBufferLayers,
    roomData, rlData, flowData, heatData, bufData, layerGrid,
    lockoutAreas, defrostPauseAreas, defrostExtractAreas,
    floors, mixers, hasFloorPanel, floorData, roomHeatData,
  } = ds;

  const selectedT = selectedTimeIdx !== null ? result[selectedTimeIdx].time / 60 : null;
  const selectedPoint = selectedTimeIdx !== null ? result[selectedTimeIdx] : null;
  const totalMinutes = result[result.length - 1].time / 60;
  /** Cursorposition 0…1 – Overlay braucht nur den Bruchteil, nicht den Index. */
  const refFrac = selectedT !== null && totalMinutes > 0
    ? Math.min(1, Math.max(0, selectedT / totalMinutes))
    : null;

  // Linienkonfigurationen stabil halten – sonst zeichnen die memoisierten
  // Chartkörper bei jedem Render neu.
  const radiatorLines = useMemo<ChartLine[]>(
    () => radiators.map((r, i) => ({ key: r.nodeId, name: r.label, color: PALETTE[i % PALETTE.length] })),
    [radiators],
  );
  const flowLines = useMemo<ChartLine[]>(() => [
    ...radiatorLines,
    ...bypasses.map((b, i) => ({
      key: b.nodeId,
      name: `↩ ${b.label}`,
      color: PALETTE[(radiators.length + i) % PALETTE.length],
      dash: '5 3',
    })),
    { key: '__total', name: 'Σ Heizkreis', color: '#0f766e' },
    ...(hasGenerator ? [{ key: '__gen', name: 'Erzeugerpumpe', color: '#f97316', dash: '5 3' }] : []),
  ], [radiatorLines, bypasses, radiators.length, hasGenerator]);

  const floorLines = useMemo<ChartLine[]>(() => [
    ...floors.flatMap(f => [
      { key: `${f.nodeId}__s`, name: `${f.label} Estrich`, color: PALETTE[f.index % PALETTE.length] },
      { key: `${f.nodeId}__f`, name: `${f.label} Boden`, color: PALETTE[f.index % PALETTE.length], dash: '4 3' },
    ]),
    ...mixers.map(m => ({ key: `${m.nodeId}__mix`, name: `${m.label} VL`, color: '#7c3aed', dash: '8 3', width: 2 })),
  ], [floors, mixers]);

  // Klickposition auf einen Ergebnis-Index abbilden
  const handleClick = useCallback((data: unknown) => {
    const d = data as { activePayload?: { payload?: { t?: number } }[] } | null;
    const t_min = d?.activePayload?.[0]?.payload?.t;
    if (t_min == null) return;
    const idx = result.findIndex(p => p.time >= t_min * 60);
    onTimeSelect(idx >= 0 ? idx : result.length - 1);
  }, [result, onTimeSelect]);

  // ── Ziehgriff zum Verändern der Panelhöhe ────────────────────────────────
  const startResize = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = height;
    const onMove = (me: MouseEvent) => {
      const next = Math.min(Math.max(280, startH - (me.clientY - startY)), window.innerHeight - 160);
      onResize(next);
    };
    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }, [height, onResize]);

  return (
    <div
      className={`bg-white shrink-0 flex flex-col overflow-hidden ${expanded
        ? 'fixed left-0 right-0 bottom-0 top-12 z-30 shadow-2xl border-t border-gray-300'
        : 'border-t border-gray-200'}`}
      style={{ height: expanded ? undefined : height }}
    >
      {/* Ziehgriff: Panelhöhe verändern */}
      <div
        onMouseDown={startResize}
        title="Höhe ziehen"
        className="h-1.5 -mt-0.5 cursor-row-resize bg-transparent hover:bg-indigo-200 transition-colors"
      />
      <div className="flex items-center px-4 py-1.5 border-b border-gray-100 bg-gray-50 gap-3 shrink-0">
        <span className="text-sm font-semibold text-gray-700">Simulationsergebnisse</span>
        {/* Tab buttons */}
        <button
          className={`text-xs px-2 py-0.5 rounded transition-colors ${activeTab === 'charts' ? 'bg-indigo-600 text-white' : 'bg-gray-100 hover:bg-gray-200 text-gray-600'}`}
          onClick={() => setActiveTab('charts')}
        >Diagramme</button>
        <button
          className={`text-xs px-2 py-0.5 rounded transition-colors ${activeTab === 'energy' ? 'bg-indigo-600 text-white' : 'bg-gray-100 hover:bg-gray-200 text-gray-600'}`}
          onClick={() => setActiveTab('energy')}
        >Energie</button>
        <span className="text-xs text-gray-400">
          {result.length} Schritte · {(result[result.length - 1].time / 3600).toFixed(2)} h
        </span>
        {selectedTimeIdx !== null && (
          <span className="text-xs text-indigo-600 font-medium">
            ▶ t = {(result[selectedTimeIdx].time / 60).toFixed(1)} min
          </span>
        )}
        {truncated && <span className="text-xs text-amber-600">⚠ auf {result.length} Schritte begrenzt</span>}
        {selectedTimeIdx !== null && (
          <button className="text-xs text-gray-400 hover:text-gray-600" onClick={() => onTimeSelect(-1)}>
            ✕ Auswahl
          </button>
        )}
        <button
          className="text-xs bg-gray-100 hover:bg-gray-200 text-gray-600 px-2 py-0.5 rounded transition-colors"
          onClick={() => exportSimulationCSV(result)}
        >
          ↓ CSV
        </button>
        <button
          className="text-xs bg-gray-100 hover:bg-gray-200 text-gray-600 px-2 py-0.5 rounded transition-colors"
          onClick={onToggleExpanded}
          title={expanded ? 'Großansicht beenden' : 'Großansicht (volle Fensterhöhe)'}
        >
          {expanded ? '🗗 Normal' : '🗖 Groß'}
        </button>
        <button onClick={onClose} className="ml-auto text-gray-400 hover:text-gray-600">✕</button>
      </div>

      {activeTab === 'energy' && globalParams ? (
        <div className="flex-1 min-h-0">
          <EnergyReport result={result} nodes={nodes} globalParams={globalParams} balance={balance} />
        </div>
      ) : (
        <>
          {/* Timeline slider */}
          <div className="flex items-center gap-2 px-3 py-1 border-b border-gray-100 bg-gray-50/60 shrink-0">
            <span className="text-xs text-gray-400 shrink-0 w-8">0</span>
            <input
              type="range" min={0} max={result.length - 1}
              value={sliderValue}
              onChange={e => commitIdx(parseInt(e.target.value))}
              className="flex-1 accent-indigo-500" style={{ height: 4 }}
            />
            <span className="text-xs text-gray-400 shrink-0 w-12 text-right">
              {(result[result.length - 1].time / 60).toFixed(0)} min
            </span>
          </div>

          {/* Diagrammhöhe folgt der Panelhöhe (Ziehgriff oben) */}
          <div className="flex flex-1 min-h-[120px]">
            <ChartPanel title="Raumtemp. (°C)" unit="°C" data={roomData} lines={radiatorLines}
              refFrac={refFrac} onClick={handleClick} xLabel="min" />
            <ChartPanel title="Rücklauftemp. (°C)" unit="°C" data={rlData} lines={radiatorLines}
              refFrac={refFrac} onClick={handleClick} borderLeft xLabel="min" />
            <ChartPanel title="Volumenstrom (m³/h)" unit="m³/h" data={flowData} lines={flowLines}
              refFrac={refFrac} onClick={handleClick} borderLeft xLabel="min" />
            {hasGenerator ? (
              <GeneratorChartPanel data={bufData} lockoutAreas={lockoutAreas}
                defrostPauseAreas={defrostPauseAreas} defrostExtractAreas={defrostExtractAreas}
                refFrac={refFrac} onClick={handleClick} borderLeft />
            ) : hasBuffer ? (
              <BufferChartPanel data={bufData} refFrac={refFrac} onClick={handleClick} borderLeft />
            ) : (
              <ChartPanel title="Wärmeleistung (W)" unit="W" data={heatData} lines={radiatorLines}
                refFrac={refFrac} onClick={handleClick} borderLeft xLabel="min" />
            )}
          </div>
          {hasFloorPanel && (
            <div className="flex flex-1 min-h-[120px] border-t border-gray-100">
              <ChartPanel title="Estrich / Boden / Mischer-VL (°C)" unit="°C" data={floorData} lines={floorLines}
                refFrac={refFrac} onClick={handleClick} xLabel="min" />
              <ChartPanel title="Leistung an den Raum (W)" unit="W" data={roomHeatData} lines={radiatorLines}
                refFrac={refFrac} onClick={handleClick} borderLeft xLabel="min" />
            </div>
          )}
          {nBufferLayers > 0 && (
            <BufferLayersHeatmap
              grid={layerGrid}
              nLayers={nBufferLayers}
              selectedTemps={selectedPoint?.buffer?.layerTemps ?? null}
              selectedT={selectedT}
              totalMinutes={totalMinutes}
              onTimeSelect={onTimeSelect}
              resultLength={result.length}
            />
          )}
        </>
      )}
    </div>
  );
}

/** Eine Linie im statischen Chartkörper. */
type ChartLine = { key: string; name: string; color: string; dash?: string; width?: number };

/**
 * Plotränder: dieselben Werte benutzen Achse und Zeit-Cursor, damit der Cursor
 * exakt über der Zeitachse sitzt.
 */
const PLOT_LEFT = 40;
const PLOT_RIGHT = 8;
/** Innenabstand der Panels (`px-1`) – absolute Overlays rechnen ab dem Rahmen. */
const PANEL_PAD = 4;
/** Oberkante der Plotfläche (Titelzeile + `margin.top`). */
const CURSOR_TOP = 24;
/** Abstand Unterkante: `pb-5` (20 px) + Zeitachse (30 px). */
const CURSOR_BOTTOM_BASE = 50;

/**
 * Zeit-Cursor als **Overlay** statt als Recharts-`ReferenceLine`.
 *
 * Vorher hing jedes Diagramm am Zeitindex: ein Slider-Schritt hat 13 Recharts-
 * Charts neu gezeichnet (~30 ms/Frame). Jetzt bewegt sich beim Ziehen nur noch
 * dieses eine Element – die Chartkörper sind memoisiert und rendern nicht neu.
 */
function TimeCursor({ frac, left = PLOT_LEFT + PANEL_PAD, right = PLOT_RIGHT + PANEL_PAD, top = CURSOR_TOP, bottom = CURSOR_BOTTOM_BASE }: {
  frac: number | null;
  left?: number;
  right?: number;
  top?: number;
  bottom?: number;
}) {
  if (frac === null) return null;
  return (
    <div className="pointer-events-none absolute z-10" style={{ left, right, top, bottom }}>
      <div className="absolute top-0 bottom-0 w-px bg-indigo-500/80" style={{ left: `${frac * 100}%` }} />
    </div>
  );
}

/**
 * Höhe der Recharts-Legende messen: sie liegt unter der Plotfläche und wächst,
 * wenn Einträge umbrechen (z. B. Erzeuger-Chart). Damit endet der Cursor immer
 * genau an der Zeitachse – ohne fest geratene Werte.
 */
function useLegendHeight(ref: React.RefObject<HTMLDivElement | null>) {
  const [h, setH] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => {
      const legend = el.querySelector('.recharts-legend-wrapper');
      setH(legend ? Math.round(legend.getBoundingClientRect().height) : 0);
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return h;
}

/**
 * Chartkörper **ohne** Zeitabhängigkeit: `memo` verhindert das Neuzeichnen beim
 * Bewegen des Zeitreglers (Hauptkostenpunkt der Diagrammansicht).
 */
const StaticLineChart = memo(function StaticLineChart({ data, lines, unit, onClick, xLabel }: {
  data: Record<string, number>[];
  lines: ChartLine[];
  unit: string;
  onClick: (data: unknown) => void;
  xLabel?: string;
}) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <LineChart data={data} margin={{ top: 2, right: PLOT_RIGHT, left: 0, bottom: 0 }} onClick={onClick}
        style={{ cursor: 'crosshair' }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
        <XAxis dataKey="t" tick={{ fontSize: 9 }}
          label={xLabel ? { value: xLabel, position: 'insideBottomRight', offset: 0, fontSize: 9 } : undefined} />
        <YAxis width={PLOT_LEFT} tick={{ fontSize: 9 }} domain={['auto', 'auto']} />
        <Tooltip content={<HydraTooltip unit={unit} />} />
        <Legend iconSize={8} wrapperStyle={{ fontSize: 10, paddingTop: 2 }} formatter={v => String(v)} />
        {lines.map(l => (
          <Line key={l.key} type="monotone" dataKey={l.key} name={l.name} stroke={l.color}
            dot={false} strokeWidth={l.width ?? 1.5} strokeDasharray={l.dash} isAnimationActive={false} />
        ))}
      </LineChart>
    </ResponsiveContainer>
  );
});

function ChartPanel({ title, unit, data, lines, refFrac, onClick, borderLeft = false, xLabel }: {
  title: string;
  unit: string;
  data: Record<string, number>[];
  lines: ChartLine[];
  refFrac: number | null;
  onClick: (data: unknown) => void;
  borderLeft?: boolean;
  xLabel?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const legendH = useLegendHeight(ref);
  return (
    <div ref={ref} className={`relative flex-1 flex flex-col px-1 pt-1 pb-5 overflow-hidden ${borderLeft ? 'border-l border-gray-100' : ''}`}>
      <div className="text-xs text-gray-500 text-center mb-0.5 shrink-0">{title}</div>
      <StaticLineChart data={data} lines={lines} unit={unit} onClick={onClick} xLabel={xLabel} />
      <TimeCursor frac={refFrac} bottom={CURSOR_BOTTOM_BASE + legendH} />
    </div>
  );
}

const BUFFER_PANEL_LINES: ChartLine[] = [
  { key: 'top', name: 'oben (°C)', color: '#ef4444' },
  { key: 'bot', name: 'unten (°C)', color: '#3b82f6' },
  { key: 'gen', name: 'Gen. (kW)', color: '#f59e0b', dash: '4 2', width: 1 },
];

function BufferChartPanel({ data, refFrac, onClick, borderLeft }: {
  data: { t: number; top: number; bot: number; gen: number }[];
  refFrac: number | null;
  onClick: (data: unknown) => void;
  borderLeft?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const legendH = useLegendHeight(ref);
  return (
    <div ref={ref} className={`relative flex-1 flex flex-col px-1 pt-1 pb-5 overflow-hidden ${borderLeft ? 'border-l border-gray-100' : ''}`}>
      <div className="text-xs text-gray-500 text-center mb-0.5 shrink-0">Pufferspeicher (°C / kW)</div>
      <StaticLineChart data={data} lines={BUFFER_PANEL_LINES} unit="" onClick={onClick} />
      <TimeCursor frac={refFrac} bottom={CURSOR_BOTTOM_BASE + legendH} />
    </div>
  );
}

/** Farbskala kalt → heiß (skaliert auf den tatsächlichen Temperaturbereich). */
function tempColour(frac: number): string {
  const f = Math.min(1, Math.max(0, frac));
  const r = Math.round(f * 220 + (1 - f) * 40);
  const g = Math.round(f * 60 + (1 - f) * 110);
  const b = Math.round((1 - f) * 230 + f * 70);
  return `rgb(${r},${g},${b})`;
}

/**
 * Pufferschichten als **Zeit-Temperaturbild**: eine Zeile je Schicht
 * (oben = Kopf), Farbe = Temperatur. Statt zehn überlagerter Linien ist der
 * Verlauf so sofort ablesbar – und weil hier kein Recharts arbeitet, kostet es
 * praktisch keine Rechenzeit.
 */
/**
 * Zeilenraster des Pufferschicht-Bildes: memoisiert, damit beim Bewegen des
 * Zeitreglers nur der Cursor-Marker neu gerendert wird und nicht hunderte
 * Farbverlaufs-Zeilen.
 */
const LayerGrid = memo(function LayerGrid({ rows, nLayers, onTimeSelect, resultLength }: {
  rows: string[];
  nLayers: number;
  onTimeSelect: (idx: number) => void;
  resultLength: number;
}) {
  const handleClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const frac = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    onTimeSelect(Math.round(frac * (resultLength - 1)));
  }, [onTimeSelect, resultLength]);
  return (
    <div
      className="h-full w-full rounded overflow-hidden cursor-crosshair border border-gray-200"
      onClick={handleClick}
      title="Klicken setzt den Zeitpunkt"
    >
      {rows.map((bg, i) => (
        <div key={i} style={{ height: `${100 / Math.max(1, nLayers)}%`, background: bg }} />
      ))}
    </div>
  );
});

function BufferLayersHeatmap({ grid, nLayers, selectedTemps, selectedT, totalMinutes, onTimeSelect, resultLength }: {
  grid: { t: number; temps: number[] }[];
  nLayers: number;
  selectedTemps: number[] | null;
  selectedT: number | null;
  totalMinutes: number;
  onTimeSelect: (idx: number) => void;
  resultLength: number;
}) {
  // Farbbereich aus allen Schichten bestimmen
  const { lo, hi } = useMemo(() => {
    let mn = Infinity, mx = -Infinity;
    for (const col of grid) {
      for (const T of col.temps) { if (T < mn) mn = T; if (T > mx) mx = T; }
    }
    if (!Number.isFinite(mn)) return { lo: 0, hi: 100 };
    const pad = Math.max(0.5, (mx - mn) * 0.02);
    return { lo: mn - pad, hi: mx + pad };
  }, [grid]);

  const span = Math.max(0.001, hi - lo);
  // Zeilen von oben (Kopf = letzte Schicht) nach unten (Boden)
  const rows = useMemo(() => {
    if (grid.length === 0) return [];
    const out: string[] = [];
    for (let layer = nLayers - 1; layer >= 0; layer--) {
      const stops: string[] = [];
      for (let i = 0; i < grid.length; i++) {
        const T = grid[i].temps[layer] ?? lo;
        const pos = grid.length > 1 ? (i / (grid.length - 1)) * 100 : 0;
        stops.push(`${tempColour((T - lo) / span)} ${pos.toFixed(2)}%`);
      }
      out.push(`linear-gradient(to right, ${stops.join(', ')})`);
    }
    return out;
  }, [grid, nLayers, lo, span]);

  const headT = selectedTemps && selectedTemps.length > 0 ? selectedTemps[selectedTemps.length - 1] : null;
  const bottomT = selectedTemps && selectedTemps.length > 0 ? selectedTemps[0] : null;

  return (
    <div className="border-t border-gray-100 flex flex-col px-3 pt-1 pb-1 shrink-0" style={{ height: 168 }}>
      <div className="flex items-center gap-3 text-xs text-gray-500">
        <span className="font-medium">Pufferschichten</span>
        <span className="text-gray-400">{nLayers} Schichten · oben = Kopf</span>
        {headT != null && bottomT != null && (
          <span className="ml-auto tabular-nums">
            {selectedT != null && <span className="text-indigo-600 font-medium">t = {selectedT.toFixed(1)} min: </span>}
            Kopf <span className="text-red-500 font-medium">{headT.toFixed(1)} °C</span>
            <span className="text-gray-300"> · </span>
            Boden <span className="text-blue-600 font-medium">{bottomT.toFixed(1)} °C</span>
          </span>
        )}
      </div>

      <div className="flex items-stretch gap-1 flex-1 min-h-0 mt-1">
        {/* Skalenbeschriftung links */}
        <div className="flex flex-col justify-between text-[9px] text-gray-400 py-0.5">
          <span>Kopf {hi.toFixed(0)}°</span>
          <span>Boden {lo.toFixed(0)}°</span>
        </div>
        <div className="flex-1 relative min-w-0">
          <LayerGrid rows={rows} nLayers={nLayers} onTimeSelect={onTimeSelect} resultLength={resultLength} />
          {selectedT != null && totalMinutes > 0 && (
            <div
              className="absolute top-0 bottom-0 w-px bg-indigo-500/80 pointer-events-none"
              style={{ left: `${(selectedT / totalMinutes) * 100}%` }}
            />
          )}
        </div>
        {/* Farbskala rechts */}
        <div className="flex flex-col items-center justify-between text-[9px] text-gray-400 py-0.5">
          <span>{hi.toFixed(1)}°C</span>
          <div className="w-2.5 flex-1 my-1 rounded"
            style={{ background: `linear-gradient(to bottom, ${tempColour(1)}, ${tempColour(0.5)}, ${tempColour(0)})` }} />
          <span>{lo.toFixed(1)}°C</span>
        </div>
      </div>

      <div className="flex justify-between text-[9px] text-gray-400 pl-10 pr-8">
        <span>0 min</span>
        <span>{totalMinutes.toFixed(0)} min</span>
      </div>
    </div>
  );
}

const GEN_PLOT_LEFT = 36;
const GEN_PLOT_RIGHT = 32;

/** Erzeuger-Chart als statischer, memoisierter Körper (Zeit-Cursor liegt darüber). */
const StaticGeneratorChart = memo(function StaticGeneratorChart({ data, lockoutAreas, defrostPauseAreas, defrostExtractAreas, onClick }: {
  data: { t: number; top: number; bot: number; pct: number; sensor?: number; vl?: number; rl?: number; circuitRl?: number }[];
  lockoutAreas: { t1: number; t2: number }[];
  defrostPauseAreas: { t1: number; t2: number }[];
  defrostExtractAreas: { t1: number; t2: number }[];
  onClick: (data: unknown) => void;
}) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <ComposedChart data={data} margin={{ top: 2, right: 0, left: 0, bottom: 0 }} onClick={onClick}
        style={{ cursor: 'crosshair' }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
        <XAxis dataKey="t" tick={{ fontSize: 9 }} />
        <YAxis yAxisId="left" width={GEN_PLOT_LEFT} tick={{ fontSize: 9 }} domain={[0, 100]} unit="%" />
        <YAxis yAxisId="right" orientation="right" width={GEN_PLOT_RIGHT} tick={{ fontSize: 9 }} domain={['auto', 'auto']} unit="°C" />
        <Tooltip />
        <Legend iconSize={8} wrapperStyle={{ fontSize: 10, paddingTop: 2 }} />
          {lockoutAreas.map((a, i) => (
            <ReferenceArea key={`lo${i}`} yAxisId="left" x1={a.t1} x2={a.t2}
              fill="#d1d5db" fillOpacity={0.5} label={{ value: '🔒', fontSize: 8 }} />
          ))}
          {/* Abtauung: hellblau = Pausen (Pumpe an, Leistung 0), kräftig = Wärmeentzug */}
          {defrostPauseAreas.map((a, i) => (
            <ReferenceArea key={`dp${i}`} yAxisId="left" x1={a.t1} x2={a.t2}
              fill="#bae6fd" fillOpacity={0.7} label={{ value: '❄', fontSize: 8 }} />
          ))}
          {defrostExtractAreas.map((a, i) => (
            <ReferenceArea key={`da${i}`} yAxisId="left" x1={a.t1} x2={a.t2}
              fill="#38bdf8" fillOpacity={0.6} label={{ value: '❄', fontSize: 8 }} />
          ))}
          <Line yAxisId="left" type="monotone" dataKey="pct" name="Leistung %" stroke="#f97316"
            dot={false} strokeWidth={1.5} isAnimationActive={false} />
          {/* Vor-/Rücklauf des Erzeugers (Primärseite) – bei Pufferbetrieb aus dem Puffer */}
          <Line yAxisId="right" type="monotone" dataKey="vl" name="VL Erzeuger" stroke="#ef4444"
            dot={false} strokeWidth={1.5} isAnimationActive={false} />
          <Line yAxisId="right" type="monotone" dataKey="rl" name="RL Erzeuger" stroke="#3b82f6"
            dot={false} strokeWidth={1.5} isAnimationActive={false} />
          <Line yAxisId="right" type="monotone" dataKey="sensor" name="Sensor" stroke="#a855f7"
            dot={false} strokeWidth={1} strokeDasharray="4 2" isAnimationActive={false} />
          {/* Vergleich: Heizkreisrücklauf – wird im Puffer hochgemischt */}
          <Line yAxisId="right" type="monotone" dataKey="circuitRl" name="RL Heizkreis" stroke="#9ca3af"
            dot={false} strokeWidth={1} strokeDasharray="2 3" isAnimationActive={false} />
      </ComposedChart>
    </ResponsiveContainer>
  );
});

function GeneratorChartPanel({ data, lockoutAreas, defrostPauseAreas, defrostExtractAreas, refFrac, onClick, borderLeft }: {
  data: { t: number; top: number; bot: number; pct: number; sensor?: number; vl?: number; rl?: number; circuitRl?: number }[];
  lockoutAreas: { t1: number; t2: number }[];
  defrostPauseAreas: { t1: number; t2: number }[];
  defrostExtractAreas: { t1: number; t2: number }[];
  refFrac: number | null;
  onClick: (data: unknown) => void;
  borderLeft?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const legendH = useLegendHeight(ref);
  const hasDefrost = defrostPauseAreas.length > 0 || defrostExtractAreas.length > 0;
  return (
    <div ref={ref} className={`relative flex-1 flex flex-col px-1 pt-1 pb-5 overflow-hidden ${borderLeft ? 'border-l border-gray-100' : ''}`}>
      <div className="text-xs text-gray-500 text-center mb-0.5 shrink-0">
        Wärmeerzeuger (% / °C)
        {hasDefrost && <span className="text-sky-500"> · ❄ Abtauung</span>}
      </div>
      <StaticGeneratorChart data={data} lockoutAreas={lockoutAreas}
        defrostPauseAreas={defrostPauseAreas} defrostExtractAreas={defrostExtractAreas} onClick={onClick} />
      <TimeCursor frac={refFrac} bottom={CURSOR_BOTTOM_BASE + legendH}
        left={GEN_PLOT_LEFT + PANEL_PAD} right={GEN_PLOT_RIGHT + PANEL_PAD} />
    </div>
  );
}
