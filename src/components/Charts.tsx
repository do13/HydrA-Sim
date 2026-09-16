import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip,
  Legend, ResponsiveContainer, ReferenceLine,
} from 'recharts';
import type { SimulationResult } from '../engine/simulation';

const PALETTE = ['#ef4444', '#3b82f6', '#22c55e', '#f59e0b', '#8b5cf6', '#06b6d4', '#ec4899'];

interface ChartsProps {
  result: SimulationResult;
  truncated: boolean;
  onClose: () => void;
}

export function Charts({ result, truncated, onClose }: ChartsProps) {
  if (result.length === 0) return null;

  const radiators = result[0].radiators.map(r => ({ nodeId: r.nodeId, label: r.label }));

  // Downsample to max 300 visible points for performance
  const step = Math.max(1, Math.floor(result.length / 300));
  const visible = result.filter((_, i) => i % step === 0 || i === result.length - 1);

  const tempData = visible.map(d => ({
    t: +(d.time / 60).toFixed(1),
    ...Object.fromEntries(d.radiators.map(r => [`t_${r.nodeId}`, +r.roomTemp.toFixed(2)])),
  }));

  const flowData = visible.map(d => ({
    t: +(d.time / 60).toFixed(1),
    ...Object.fromEntries(d.radiators.map(r => [`v_${r.nodeId}`, +r.flowM3h.toFixed(4)])),
  }));

  const heatData = visible.map(d => ({
    t: +(d.time / 60).toFixed(1),
    ...Object.fromEntries(d.radiators.map(r => [`q_${r.nodeId}`, +r.heatW.toFixed(1)])),
  }));

  return (
    <div className="bg-white border-t border-gray-200 shrink-0" style={{ height: 280 }}>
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

      <div className="flex h-full overflow-hidden">
        {/* Raumtemperatur */}
        <ChartPanel title="Raumtemperatur (°C)" data={tempData}>
          {radiators.map((r, i) => (
            <Line
              key={r.nodeId}
              type="monotone"
              dataKey={`t_${r.nodeId}`}
              name={r.label}
              stroke={PALETTE[i % PALETTE.length]}
              dot={false}
              strokeWidth={1.5}
            />
          ))}
          {radiators.map(r => {
            // Draw target temperature as a dashed horizontal reference
            const d = result[0].radiators.find(x => x.nodeId === r.nodeId);
            return d ? null : null; // target temp comes from node data - skip for now
          })}
        </ChartPanel>

        {/* Volumenstrom */}
        <ChartPanel title="Volumenstrom (m³/h)" data={flowData} borderLeft>
          {radiators.map((r, i) => (
            <Line
              key={r.nodeId}
              type="monotone"
              dataKey={`v_${r.nodeId}`}
              name={r.label}
              stroke={PALETTE[i % PALETTE.length]}
              dot={false}
              strokeWidth={1.5}
            />
          ))}
        </ChartPanel>

        {/* Wärmeleistung */}
        <ChartPanel title="Wärmeleistung (W)" data={heatData} borderLeft>
          {radiators.map((r, i) => (
            <Line
              key={r.nodeId}
              type="monotone"
              dataKey={`q_${r.nodeId}`}
              name={r.label}
              stroke={PALETTE[i % PALETTE.length]}
              dot={false}
              strokeWidth={1.5}
            />
          ))}
        </ChartPanel>
      </div>
    </div>
  );
}

function ChartPanel({
  title, data, children, borderLeft = false,
}: {
  title: string;
  data: Record<string, number>[];
  children: React.ReactNode;
  borderLeft?: boolean;
}) {
  return (
    <div className={`flex-1 px-1 pt-1 pb-6 ${borderLeft ? 'border-l border-gray-100' : ''}`}>
      <div className="text-xs text-gray-500 text-center mb-0.5">{title}</div>
      <ResponsiveContainer width="100%" height={200}>
        <LineChart data={data} margin={{ top: 2, right: 8, left: -10, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
          <XAxis
            dataKey="t"
            tick={{ fontSize: 9 }}
            label={{ value: 'min', position: 'insideBottomRight', offset: 0, fontSize: 9 }}
          />
          <YAxis tick={{ fontSize: 9 }} domain={['auto', 'auto']} />
          <Tooltip
            labelFormatter={l => `${l} min`}
            contentStyle={{ fontSize: 11 }}
          />
          <Legend iconSize={8} wrapperStyle={{ fontSize: 10, paddingTop: 2 }} />
          {children}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
