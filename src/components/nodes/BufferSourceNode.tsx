import { Handle, Position } from '@xyflow/react';
import type { NodeProps } from '@xyflow/react';
import type { BufferSourceNodeT, BufferSourceData } from '../../types';
import { useHydraulics } from '../../context/HydraulicsContext';

export function BufferSourceNode({ data, selected, id }: NodeProps<BufferSourceNodeT>) {
  const d = data as BufferSourceData;
  const hydraulics = useHydraulics();
  // Show the available pressure on the secondary outlet side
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

      {/* Buffer visualisation: temperature gradient bars */}
      <div className="px-3 py-1.5">
        <div className="flex gap-0.5 justify-center mb-1">
          {[...Array(d.bufferLayers ?? 10)].map((_, i) => {
            const frac = i / ((d.bufferLayers ?? 10) - 1); // 0=bottom, 1=top
            const r = Math.round(frac * 220 + (1 - frac) * 100);
            const g = Math.round(frac * 100 + (1 - frac) * 150);
            const b = Math.round((1 - frac) * 220 + frac * 80);
            return (
              <div
                key={i}
                className="rounded-sm"
                style={{ width: 8, height: 28, background: `rgb(${r},${g},${b})` }}
              />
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

      {/* Secondary outlet to heating network */}
      <Handle
        type="source"
        position={Position.Right}
        style={{ background: '#3b82f6', width: 10, height: 10 }}
      />
    </div>
  );
}
