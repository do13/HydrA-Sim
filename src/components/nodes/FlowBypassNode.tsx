import { Handle, Position } from '@xyflow/react';
import type { NodeProps } from '@xyflow/react';
import type { FlowBypassNodeT, FlowBypassData } from '../../types';
import { useTimeline } from '../../context/SimTimelineContext';

export function FlowBypassNode({ data, selected, id }: NodeProps<FlowBypassNodeT>) {
  const d = data as FlowBypassData;
  const timeline = useTimeline();

  const bypass = timeline.point?.bypasses?.find(b => b.nodeId === id);
  const flowM3h = bypass?.flowM3h ?? null;
  const valvePos = bypass?.valvePos ?? null;

  return (
    <div
      className={`rounded-xl border-2 shadow-sm transition-shadow ${
        selected ? 'border-teal-600 shadow-md shadow-teal-100' : 'border-teal-400'
      }`}
      style={{ width: 140, background: 'linear-gradient(to right, #f0fdfa, #ecfeff)' }}
    >
      <div className="bg-teal-600 text-white text-xs font-bold px-2 py-1 rounded-t-xl text-center tracking-wide truncate">
        {d.label}
      </div>
      <div className="px-2 py-1.5 text-center">
        <div className="text-base leading-none mb-0.5">↩</div>
        <div className="text-xs text-gray-500">Min {d.minFlow} m³/h</div>
        {valvePos !== null && (
          <div className={`text-xs font-semibold ${valvePos > 0.05 ? 'text-teal-600' : 'text-gray-400'}`}>
            {(valvePos * 100).toFixed(0)} % offen
          </div>
        )}
        {flowM3h !== null && (
          <div className="text-xs text-gray-500">{flowM3h.toFixed(3)} m³/h</div>
        )}
      </div>
      {/* Single target handle – same connection pattern as radiator */}
      <Handle
        type="target"
        position={Position.Left}
        style={{ background: '#0d9488', width: 10, height: 10 }}
        title="Eingang (parallel zum Heizkreis anschließen)"
      />
    </div>
  );
}
