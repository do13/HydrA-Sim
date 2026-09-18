import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip,
  Legend, ResponsiveContainer, ReferenceLine, ComposedChart,
  ReferenceArea,
} from 'recharts';
import type { SimulationResult } from '../engine/simulation';
import { exportSimulationCSV } from '../utils/export';

const PALETTE = ['#ef4444', '#3b82f6', '#22c55e', '#f59e0b', '#8b5cf6', '#06b6d4', '#ec4899'];

interface ChartsProps {
  result: SimulationResult;
  truncated: boolean;
  selectedTimeIdx: number | null;
  onTimeSelect: (idx: number) => void;
  onClose: () => void;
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

export function Charts({ result, truncated, selectedTimeIdx, onTimeSelect, onClose }: ChartsProps) {
  if (result.length === 0) return null;

  const radiators = result[0].radiators.map(r => ({ nodeId: r.nodeId, label: r.label }));
  const bypasses  = result[0].bypasses?.map(b => ({ nodeId: b.nodeId, label: b.label })) ?? [];
  const hasBuffer = result[0].buffer !== undefined;
  const hasGenerator = hasBuffer && result.some(d => d.buffer?.generatorPowerW !== undefined);

  const step = Math.max(1, Math.floor(result.length / 400));
  const visible = result.filter((_, i) => i % step === 0 || i === result.length - 1);

  // Build chart datasets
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
  }));
  const heatData = visible.map(d => ({
    t: +(d.time / 60).toFixed(1),
    ...Object.fromEntries(d.radiators.map(r => [r.nodeId, +r.heatW.toFixed(1)])),
  }));
  const bufData = hasBuffer ? visible.map(d => ({
    t: +(d.time / 60).toFixed(1),
    top: +(d.buffer!.topTemp.toFixed(1)),
    bot: +(d.buffer!.bottomTemp.toFixed(1)),
    gen: +(d.buffer!.generatorPowerW / 1000).toFixed(2),
    pct: +(d.buffer!.generatorPowerPercent ?? 0).toFixed(1),
    sensor: d.buffer!.sensorTemp != null ? +d.buffer!.sensorTemp.toFixed(1) : undefined,
    locked: d.buffer!.lockoutActive ? 1 : 0,
  })) : [];

  // Compute lockout reference areas (contiguous locked segments)
  const lockoutAreas: { t1: number; t2: number }[] = [];
  if (bufData.length > 0) {
    let start: number | null = null;
    for (const pt of bufData) {
      if (pt.locked && start === null) start = pt.t;
      if (!pt.locked && start !== null) { lockoutAreas.push({ t1: start, t2: pt.t }); start = null; }
    }
    if (start !== null) lockoutAreas.push({ t1: start, t2: bufData[bufData.length - 1].t });
  }

  const selectedT = selectedTimeIdx !== null ? result[selectedTimeIdx].time / 60 : null;

  // Map click position back to result index
  const handleClick = (data: unknown) => {
    const d = data as { activePayload?: { payload?: { t?: number } }[] } | null;
    const t_min = d?.activePayload?.[0]?.payload?.t;
    if (t_min == null) return;
    const t_sec = t_min * 60;
    const idx = result.findIndex(p => p.time >= t_sec);
    onTimeSelect(idx >= 0 ? idx : result.length - 1);
  };

  return (
    <div className="bg-white border-t border-gray-200 shrink-0" style={{ height: 342 }}>
      <div className="flex items-center px-4 py-1.5 border-b border-gray-100 bg-gray-50 gap-3">
        <span className="text-sm font-semibold text-gray-700">Simulationsergebnisse</span>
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
        <button onClick={onClose} className="ml-auto text-gray-400 hover:text-gray-600">✕</button>
      </div>

      {/* Timeline slider */}
      <div className="flex items-center gap-2 px-3 py-1 border-b border-gray-100 bg-gray-50/60">
        <span className="text-xs text-gray-400 shrink-0 w-8">0</span>
        <input
          type="range"
          min={0}
          max={result.length - 1}
          value={selectedTimeIdx ?? 0}
          onChange={e => onTimeSelect(parseInt(e.target.value))}
          className="flex-1 accent-indigo-500"
          style={{ height: 4 }}
        />
        <span className="text-xs text-gray-400 shrink-0 w-12 text-right">
          {(result[result.length - 1].time / 60).toFixed(0)} min
        </span>
      </div>

      <div className="flex" style={{ height: 268 }}>
        <ChartPanel title="Raumtemp. (°C)" unit="°C" data={roomData} radiators={radiators}
          refT={selectedT} onClick={handleClick} />
        <ChartPanel title="Rücklauftemp. (°C)" unit="°C" data={rlData} radiators={radiators}
          refT={selectedT} onClick={handleClick} borderLeft />
        <ChartPanel title="Volumenstrom (m³/h)" unit="m³/h" data={flowData}
          radiators={radiators} extraNodes={bypasses}
          refT={selectedT} onClick={handleClick} borderLeft />
        {hasGenerator ? (
          <GeneratorChartPanel data={bufData} lockoutAreas={lockoutAreas} refT={selectedT} onClick={handleClick} borderLeft />
        ) : hasBuffer ? (
          <BufferChartPanel data={bufData} refT={selectedT} onClick={handleClick} borderLeft />
        ) : (
          <ChartPanel title="Wärmeleistung (W)" unit="W" data={heatData} radiators={radiators}
            refT={selectedT} onClick={handleClick} borderLeft />
        )}
      </div>
    </div>
  );
}

function ChartPanel({
  title, unit, data, radiators, extraNodes = [], refT, onClick, borderLeft = false,
}: {
  title: string;
  unit: string;
  data: Record<string, number>[];
  radiators: { nodeId: string; label: string }[];
  extraNodes?: { nodeId: string; label: string }[];
  refT: number | null;
  onClick: (data: unknown) => void;
  borderLeft?: boolean;
}) {
  return (
    <div className={`flex-1 flex flex-col px-1 pt-1 pb-5 overflow-hidden ${borderLeft ? 'border-l border-gray-100' : ''}`}>
      <div className="text-xs text-gray-500 text-center mb-0.5 shrink-0">{title}</div>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 2, right: 8, left: -14, bottom: 0 }} onClick={onClick}
          style={{ cursor: 'crosshair' }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
          <XAxis dataKey="t" tick={{ fontSize: 9 }}
            label={{ value: 'min', position: 'insideBottomRight', offset: 0, fontSize: 9 }} />
          <YAxis tick={{ fontSize: 9 }} domain={['auto', 'auto']} />
          <Tooltip content={<HydraTooltip unit={unit} />} />
          <Legend iconSize={8} wrapperStyle={{ fontSize: 10, paddingTop: 2 }} formatter={v => String(v)} />
          {radiators.map((r, i) => (
            <Line key={r.nodeId} type="monotone" dataKey={r.nodeId} name={r.label}
              stroke={PALETTE[i % PALETTE.length]} dot={false} strokeWidth={1.5} isAnimationActive={false} />
          ))}
          {extraNodes.map((b, i) => (
            <Line key={b.nodeId} type="monotone" dataKey={b.nodeId} name={`↩ ${b.label}`}
              stroke={PALETTE[(radiators.length + i) % PALETTE.length]}
              dot={false} strokeWidth={1.5} strokeDasharray="5 3" isAnimationActive={false} />
          ))}
          {refT !== null && (
            <ReferenceLine x={refT} stroke="#6366f1" strokeWidth={1.5} strokeDasharray="4 2" />
          )}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

function BufferChartPanel({ data, refT, onClick, borderLeft }: {
  data: { t: number; top: number; bot: number; gen: number }[];
  refT: number | null;
  onClick: (data: unknown) => void;
  borderLeft?: boolean;
}) {
  return (
    <div className={`flex-1 flex flex-col px-1 pt-1 pb-5 overflow-hidden ${borderLeft ? 'border-l border-gray-100' : ''}`}>
      <div className="text-xs text-gray-500 text-center mb-0.5 shrink-0">Pufferspeicher (°C / kW)</div>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 2, right: 8, left: -14, bottom: 0 }} onClick={onClick}
          style={{ cursor: 'crosshair' }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
          <XAxis dataKey="t" tick={{ fontSize: 9 }} />
          <YAxis tick={{ fontSize: 9 }} domain={['auto', 'auto']} />
          <Tooltip content={<HydraTooltip unit="" />} />
          <Legend iconSize={8} wrapperStyle={{ fontSize: 10, paddingTop: 2 }} />
          <Line type="monotone" dataKey="top" name="oben (°C)" stroke="#ef4444" dot={false} strokeWidth={1.5} isAnimationActive={false} />
          <Line type="monotone" dataKey="bot" name="unten (°C)" stroke="#3b82f6" dot={false} strokeWidth={1.5} isAnimationActive={false} />
          <Line type="monotone" dataKey="gen" name="Gen. (kW)" stroke="#f59e0b" dot={false} strokeWidth={1} strokeDasharray="4 2" isAnimationActive={false} />
          {refT !== null && (
            <ReferenceLine x={refT} stroke="#6366f1" strokeWidth={1.5} strokeDasharray="4 2" />
          )}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

function GeneratorChartPanel({ data, lockoutAreas, refT, onClick, borderLeft }: {
  data: { t: number; top: number; bot: number; pct: number; sensor?: number }[];
  lockoutAreas: { t1: number; t2: number }[];
  refT: number | null;
  onClick: (data: unknown) => void;
  borderLeft?: boolean;
}) {
  return (
    <div className={`flex-1 flex flex-col px-1 pt-1 pb-5 overflow-hidden ${borderLeft ? 'border-l border-gray-100' : ''}`}>
      <div className="text-xs text-gray-500 text-center mb-0.5 shrink-0">Wärmeerzeuger (% / °C)</div>
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={data} margin={{ top: 2, right: 20, left: -14, bottom: 0 }} onClick={onClick}
          style={{ cursor: 'crosshair' }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
          <XAxis dataKey="t" tick={{ fontSize: 9 }} />
          <YAxis yAxisId="left" tick={{ fontSize: 9 }} domain={[0, 100]} unit="%" />
          <YAxis yAxisId="right" orientation="right" tick={{ fontSize: 9 }} domain={['auto', 'auto']} unit="°C" />
          <Tooltip />
          <Legend iconSize={8} wrapperStyle={{ fontSize: 10, paddingTop: 2 }} />
          {lockoutAreas.map((a, i) => (
            <ReferenceArea key={i} yAxisId="left" x1={a.t1} x2={a.t2}
              fill="#d1d5db" fillOpacity={0.5} label={{ value: '🔒', fontSize: 8 }} />
          ))}
          <Line yAxisId="left" type="monotone" dataKey="pct" name="Leistung %" stroke="#f97316"
            dot={false} strokeWidth={1.5} isAnimationActive={false} />
          <Line yAxisId="right" type="monotone" dataKey="top" name="Puffer oben °C" stroke="#ef4444"
            dot={false} strokeWidth={1} strokeDasharray="3 1" isAnimationActive={false} />
          <Line yAxisId="right" type="monotone" dataKey="sensor" name="Sensor °C" stroke="#8b5cf6"
            dot={false} strokeWidth={1} isAnimationActive={false} />
          {refT !== null && (
            <ReferenceLine yAxisId="left" x={refT} stroke="#6366f1" strokeWidth={1.5} strokeDasharray="4 2" />
          )}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
