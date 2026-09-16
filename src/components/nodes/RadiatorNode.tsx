import { Handle, Position } from '@xyflow/react';
import type { NodeProps } from '@xyflow/react';
import type { RadiatorNodeT } from '../../types';
import { useHydraulics } from '../../context/HydraulicsContext';

export function RadiatorNode({ data, selected, id }: NodeProps<RadiatorNodeT>) {
  const hydraulics = useHydraulics();
  const radFlow = hydraulics?.radiatorFlows.find(r => r.nodeId === id);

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
        <div className="flex justify-center gap-0.5 mb-1.5">
          {[...Array(5)].map((_, i) => (
            <div key={i} className="w-4 h-7 bg-red-200 rounded-sm border border-red-300" />
          ))}
        </div>
        <div className="text-xs text-center text-red-800 font-semibold">{data.nominalPower} W</div>
        <div className="text-xs text-center text-red-500">
          kVs {data.kVs} · {data.targetTemp} °C
        </div>
        {radFlow !== undefined && (
          <div className="text-xs text-center text-indigo-600 font-medium mt-0.5 border-t border-red-100 pt-0.5 space-y-0.5">
            <div>{radFlow.flowM3h.toFixed(3)} m³/h</div>
            {radFlow.returnTemp !== undefined && (
              <div className="text-amber-600">RL {radFlow.returnTemp.toFixed(1)} °C</div>
            )}
            <div className="text-gray-500">Δp {(radFlow.availablePressurePa / 1000).toFixed(2)} kPa</div>
          </div>
        )}
      </div>
      <Handle type="target" position={Position.Left} style={{ background: '#10b981', width: 10, height: 10 }} />
    </div>
  );
}
