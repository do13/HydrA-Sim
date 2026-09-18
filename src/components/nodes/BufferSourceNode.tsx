import { Handle, Position } from '@xyflow/react';
import type { NodeProps } from '@xyflow/react';
import type { BufferSourceNodeT, BufferSourceData, BufferNodeT, BufferData } from '../../types';
import { useHydraulics } from '../../context/HydraulicsContext';
import { useTimeline } from '../../context/SimTimelineContext';

// ── New buffer node (topology-aware) ─────────────────────────────────────────

export function BufferNode({ data, selected }: NodeProps<BufferNodeT>) {
  const d = data as BufferData;
  const timeline = useTimeline();
  const bufSnap = timeline.point?.buffer;
  const isParallel = d.topology === 'parallel';

  // Build layer colour gradient from actual temperatures (if simulation running)
  const layerTemps = bufSnap?.layerTemps;
  const nLayers = d.bufferLayers ?? 10;

  return (
    <div
      className={`rounded-xl border-2 shadow-sm transition-shadow ${
        selected ? 'border-cyan-600 shadow-md shadow-cyan-100' : 'border-cyan-400'
      }`}
      style={{ width: 170, background: 'linear-gradient(to bottom, #fff7ed, #eff6ff)' }}
    >
      <div className="bg-cyan-600 text-white text-xs font-bold px-2 py-1 rounded-t-xl text-center tracking-wide truncate">
        {d.label}
      </div>

      <div className="px-3 py-1.5">
        {/* Layer temperature visualisation */}
        <div className="flex gap-0.5 justify-center mb-1">
          {Array.from({ length: nLayers }, (_, i) => {
            let r = 100, g = 150, b = 220;
            if (layerTemps && layerTemps.length > 0) {
              const tMin = Math.min(...layerTemps);
              const tMax = Math.max(...layerTemps);
              const frac = tMax > tMin ? (layerTemps[i] - tMin) / (tMax - tMin) : 0.5;
              r = Math.round(frac * 220 + (1 - frac) * 100);
              g = Math.round(frac * 100 + (1 - frac) * 150);
              b = Math.round((1 - frac) * 220 + frac * 80);
            } else {
              const frac = i / Math.max(1, nLayers - 1);
              r = Math.round(frac * 220 + (1 - frac) * 100);
              g = Math.round(frac * 100 + (1 - frac) * 150);
              b = Math.round((1 - frac) * 220 + frac * 80);
            }
            return (
              <div key={i} className="rounded-sm"
                style={{ width: 7, height: 26, background: `rgb(${r},${g},${b})` }} />
            );
          })}
        </div>
        <div className="text-xs text-center text-cyan-800 font-medium">{d.bufferVolume} L</div>
        <div className="text-xs text-center text-gray-500">
          {isParallel ? '4-Anschluss' : '2-Anschluss Rücklauf'}
        </div>
        {bufSnap && (
          <div className="text-xs text-center text-gray-400 mt-0.5">
            {bufSnap.topTemp.toFixed(1)} / {bufSnap.bottomTemp.toFixed(1)} °C
          </div>
        )}
      </div>

      {isParallel ? (
        // ── 4-port parallel ─────────────────────────────────────────────────
        <>
          {/* Primary top (left, upper) */}
          <Handle id="prim-top-in"    type="target" position={Position.Left}
            style={{ top: '25%', background: '#ea580c', width: 9, height: 9 }}
            title="Primärvorlauf ein (heiß vom Erzeuger)" />
          <Handle id="prim-top-out"   type="source" position={Position.Left}
            style={{ top: '25%', background: '#fed7aa', width: 7, height: 7, marginLeft: 2 }}
            title="Primärvorlauf aus" />

          {/* Primary bottom (left, lower) */}
          <Handle id="prim-bot-in"    type="target" position={Position.Left}
            style={{ top: '75%', background: '#3b82f6', width: 9, height: 9 }}
            title="Primärrücklauf ein" />
          <Handle id="prim-bot-out"   type="source" position={Position.Left}
            style={{ top: '75%', background: '#93c5fd', width: 7, height: 7, marginLeft: 2 }}
            title="Primärrücklauf aus (kalt zum Erzeuger)" />

          {/* Secondary top (right, upper) */}
          <Handle id="sec-top-out"    type="source" position={Position.Right}
            style={{ top: '25%', background: '#ea580c', width: 9, height: 9 }}
            title="Sekundärvorlauf aus (heiß → Heizkreis)" />
          <Handle id="sec-top-in"     type="target" position={Position.Right}
            style={{ top: '25%', background: '#fed7aa', width: 7, height: 7, marginRight: 2 }}
            title="Sekundärvorlauf ein" />

          {/* Secondary bottom (right, lower) */}
          <Handle id="sec-bot-in"     type="target" position={Position.Right}
            style={{ top: '75%', background: '#3b82f6', width: 9, height: 9 }}
            title="Sekundärrücklauf ein (kalt ← Heizkreis)" />
          <Handle id="sec-bot-out"    type="source" position={Position.Right}
            style={{ top: '75%', background: '#93c5fd', width: 7, height: 7, marginRight: 2 }}
            title="Sekundärrücklauf aus" />
        </>
      ) : (
        // ── 2-port series-return ─────────────────────────────────────────────
        <>
          <Handle id="in-target"  type="target" position={Position.Left}
            style={{ background: '#3b82f6', width: 10, height: 10 }}
            title="Eingang (kalt, vom Heizkreisrücklauf)" />
          <Handle id="in-source"  type="source" position={Position.Left}
            style={{ background: '#93c5fd', width: 8, height: 8, marginLeft: 2 }}
            title="Eingang" />

          <Handle id="out-source" type="source" position={Position.Right}
            style={{ background: '#ea580c', width: 10, height: 10 }}
            title="Ausgang (etwas wärmer, zum Generator-Eingang)" />
          <Handle id="out-target" type="target" position={Position.Right}
            style={{ background: '#fed7aa', width: 8, height: 8, marginRight: 2 }}
            title="Ausgang" />
        </>
      )}
    </div>
  );
}

// ── Legacy buffer-source node (kept for backward compatibility) ───────────────

export function BufferSourceNode({ data, selected, id }: NodeProps<BufferSourceNodeT>) {
  const d = data as BufferSourceData;
  const hydraulics = useHydraulics();
  const timeline = useTimeline();
  const bufSnap = timeline.point?.buffer;

  const supplyPressure = hydraulics?.nodePressures.get(id);

  return (
    <div
      className={`rounded-xl border-2 shadow-sm transition-shadow ${
        selected ? 'border-cyan-600 shadow-md shadow-cyan-100' : 'border-cyan-400'
      }`}
      style={{ width: 160, background: 'linear-gradient(to bottom, #fff7ed, #eff6ff)' }}
    >
      <div className="bg-cyan-600 text-white text-xs font-bold px-2 py-1 rounded-t-xl text-center tracking-wide truncate">
        {d.label}
      </div>

      <div className="px-3 py-1.5">
        <div className="flex gap-0.5 justify-center mb-1">
          {[...Array(d.bufferLayers ?? 10)].map((_, i) => {
            const layerTemps = bufSnap?.layerTemps;
            let r = 100, g = 150, b = 220;
            if (layerTemps && layerTemps.length > i) {
              const tMin = Math.min(...layerTemps);
              const tMax = Math.max(...layerTemps);
              const frac = tMax > tMin ? (layerTemps[i] - tMin) / (tMax - tMin) : i / Math.max(1, (d.bufferLayers ?? 10) - 1);
              r = Math.round(frac * 220 + (1 - frac) * 100);
              g = Math.round(frac * 100 + (1 - frac) * 150);
              b = Math.round((1 - frac) * 220 + frac * 80);
            } else {
              const frac = i / ((d.bufferLayers ?? 10) - 1);
              r = Math.round(frac * 220 + (1 - frac) * 100);
              g = Math.round(frac * 100 + (1 - frac) * 150);
              b = Math.round((1 - frac) * 220 + frac * 80);
            }
            return (
              <div key={i} className="rounded-sm"
                style={{ width: 8, height: 28, background: `rgb(${r},${g},${b})` }} />
            );
          })}
        </div>
        <div className="text-xs text-center text-cyan-800 font-medium">{d.bufferVolume} L</div>
        <div className="text-xs text-center text-orange-600">
          {d.generatorPower / 1000} kW
          <span className="text-gray-400 ml-1">
            ({d.generatorMode === 'on-off' ? `${d.generatorOnTemp}/${d.generatorOffTemp}°C` : 'konst.'})
          </span>
        </div>
        {supplyPressure !== undefined && (
          <div className="text-xs text-center text-gray-400 mt-0.5">
            {(supplyPressure / 1000).toFixed(1)} kPa
          </div>
        )}
      </div>

      <Handle
        id="out"
        type="source"
        position={Position.Right}
        style={{ background: '#3b82f6', width: 10, height: 10 }}
      />
    </div>
  );
}

