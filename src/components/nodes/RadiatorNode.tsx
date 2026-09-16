import { Handle, Position } from '@xyflow/react';
import type { NodeProps } from '@xyflow/react';
import type { RadiatorNodeT } from '../../types';

export function RadiatorNode({ data, selected }: NodeProps<RadiatorNodeT>) {
  return (
    <div
      className={`rounded-xl border-2 bg-red-50 shadow-sm transition-shadow ${
        selected ? 'border-red-600 shadow-red-200 shadow-md' : 'border-red-300'
      }`}
      style={{ width: 164 }}
    >
      <div className="bg-red-500 text-white text-xs font-bold px-2 py-1 rounded-t-xl text-center tracking-wide truncate">
        {data.label}
      </div>
      <div className="px-3 py-2">
        {/* Radiator fins */}
        <div className="flex justify-center gap-0.5 mb-1.5">
          {[...Array(5)].map((_, i) => (
            <div key={i} className="w-4 h-7 bg-red-200 rounded-sm border border-red-300" />
          ))}
        </div>
        <div className="text-xs text-center text-red-800 font-semibold">{data.nominalPower} W</div>
        <div className="text-xs text-center text-red-500">
          kVs {data.kVs} · {data.targetTemp} °C
        </div>
      </div>
      <Handle type="target" position={Position.Left} style={{ background: '#10b981', width: 10, height: 10 }} />
    </div>
  );
}
