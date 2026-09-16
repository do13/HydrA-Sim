import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip,
  Legend, ResponsiveContainer,
} from 'recharts';
import type { SimulationResult } from '../engine/simulation';

const PALETTE = ['#ef4444', '#3b82f6', '#22c55e', '#f59e0b', '#8b5cf6', '#06b6d4', '#ec4899'];

interface ChartsProps {
  result: SimulationResult;
  truncated: boolean;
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
          <span className="ml-auto font-medium tabular-nums">{p.value.toFixed(2)} {unit}</span>
        </div>
      ))}
    </div>
  );
}

export function Charts({ result, truncated, onClose }: ChartsProps) {
  if (result.length === 0) return null;

  const radiators = result[0].radiators.map(r => ({ nodeId: r.nodeId, label: r.label }));

  // Downsample for performance
  const step = Math.max(1, Math.floor(result.length / 400));
  const visible = result.filter((_, i) => i % step === 0 || i === result.length - 1);

  const hasBuffer = result[0].buffer !== undefined;

  const roomData = visible.map(d => ({
    t: +(d.time / 60).toFixed(1),
    ...Object.fromEntries(d.radiators.map(r => [r.nodeId, +r.roomTemp.toFixed(2)])),
  }));

  const rlData = visible.map(d => ({
    t: +(d.time / 60).toFixed(1),
    ...Object.fromEntries(d.radiators.map(r => [r.nodeId, +r.returnTemp.toFixed(2)])),
  }));

  const heatData = visible.map(d => ({
    t: +(d.time / 60).toFixed(1),
    ...Object.fromEntries(d.radiators.map(r => [r.nodeId, +r.heatW.toFixed(1)])),
  }));

  const bufferData = hasBuffer ? visible.map(d => ({
    t: +(d.time / 60).toFixed(1),
    top: +(d.buffer!.topTemp.toFixed(1)),
    bot: +(d.buffer!.bottomTemp.toFixed(1)),
    gen: +(d.buffer!.generatorPowerW / 1000).toFixed(2),
  })) : [];

  return (
    <div className="bg-white border-t border-gray-200 shrink-0" style={{ height: 310 }}>
      <div className="flex items-center px-4 py-1.5 border-b border-gray-100 bg-gray-50 gap-3">
        <span className="text-sm font-semibold text-gray-700">Simulationsergebnisse</span>
        <span className="text-xs text-gray-400">
          {result.length} Zeitschritte · {(result[result.length - 1].time / 3600).toFixed(2)} h
        </span>
        {truncated && (
          <span className="text-xs text-amber-600">⚠ auf {result.length} Schritte begrenzt</span>
        )}
        <button onClick={onClose} className="ml-auto text-gray-400 hover:text-gray-600">✕</button>
      </div>

      <div className="flex" style={{ height: 270 }}>
        <ChartPanel title="Raumtemperatur (°C)" unit="°C" data={roomData} radiators={radiators} />
        <ChartPanel title="Rücklauftemperatur (°C)" unit="°C" data={rlData} radiators={radiators} borderLeft />
        {hasBuffer ? (
          <BufferChartPanel data={bufferData} borderLeft />
        ) : (
          <ChartPanel title="Wärmeleistung (W)" unit="W" data={heatData} radiators={radiators} borderLeft />
        )}
      </div>
    </div>
  );
}

function BufferChartPanel({ data, borderLeft }: {
  data: { t: number; top: number; bot: number; gen: number }[];
  borderLeft?: boolean;
}) {
  return (
    <div className={`flex-1 flex flex-col px-1 pt-1 pb-5 overflow-hidden ${borderLeft ? 'border-l border-gray-100' : ''}`}>
      <div className="text-xs text-gray-500 text-center mb-0.5 shrink-0">Pufferspeicher (°C) / Leistung (kW)</div>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 2, right: 8, left: -14, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
          <XAxis dataKey="t" tick={{ fontSize: 9 }}
            label={{ value: 'min', position: 'insideBottomRight', offset: 0, fontSize: 9 }} />
          <YAxis tick={{ fontSize: 9 }} domain={['auto', 'auto']} />
          <Tooltip content={<HydraTooltip unit="" />} />
          <Legend iconSize={8} wrapperStyle={{ fontSize: 10, paddingTop: 2 }} />
          <Line type="monotone" dataKey="top" name="Puffer oben (°C)" stroke="#ef4444" dot={false} strokeWidth={1.5} isAnimationActive={false} />
          <Line type="monotone" dataKey="bot" name="Puffer unten (°C)" stroke="#3b82f6" dot={false} strokeWidth={1.5} isAnimationActive={false} />
          <Line type="monotone" dataKey="gen" name="Leistung (kW)" stroke="#f59e0b" dot={false} strokeWidth={1} strokeDasharray="4 2" isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

function ChartPanel({
  title, unit, data, radiators, borderLeft = false,
}: {
  title: string;
  unit: string;
  data: Record<string, number>[];
  radiators: { nodeId: string; label: string }[];
  borderLeft?: boolean;
}) {
  return (
    <div className={`flex-1 flex flex-col px-1 pt-1 pb-5 overflow-hidden ${borderLeft ? 'border-l border-gray-100' : ''}`}>
      <div className="text-xs text-gray-500 text-center mb-0.5 shrink-0">{title}</div>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 2, right: 8, left: -14, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
          <XAxis
            dataKey="t"
            tick={{ fontSize: 9 }}
            label={{ value: 'min', position: 'insideBottomRight', offset: 0, fontSize: 9 }}
          />
          <YAxis tick={{ fontSize: 9 }} domain={['auto', 'auto']} />
          <Tooltip content={<HydraTooltip unit={unit} />} />
          <Legend
            iconSize={8}
            wrapperStyle={{ fontSize: 10, paddingTop: 2 }}
            formatter={value => String(value)}
          />
          {radiators.map((r, i) => (
            <Line
              key={r.nodeId}
              type="monotone"
              dataKey={r.nodeId}
              name={r.label}
              stroke={PALETTE[i % PALETTE.length]}
              dot={false}
              strokeWidth={1.5}
              isAnimationActive={false}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
