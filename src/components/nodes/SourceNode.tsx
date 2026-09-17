import { Handle, Position } from '@xyflow/react';
import type { NodeProps } from '@xyflow/react';
import type { SourceNodeT } from '../../types';

export function SourceNode({ data, selected }: NodeProps<SourceNodeT>) {
  return (
    <div
      className={`rounded-xl border-2 bg-blue-50 shadow-sm transition-shadow ${
        selected ? 'border-blue-600 shadow-blue-200 shadow-md' : 'border-blue-300'
      }`}
      style={{ width: 148 }}
    >
      <div className="bg-blue-500 text-white text-xs font-bold px-2 py-1 rounded-t-xl text-center tracking-wide">
        {data.label}
      </div>
      <div className="px-3 py-2 text-center">
        <div className="text-2xl mb-1">🔥</div>
        <div className="text-sm font-semibold text-blue-800">{data.supplyTemp} °C</div>
        <div className="text-xs text-blue-400">Vorlauf</div>
      </div>
      <Handle type="source" position={Position.Right} style={{ background: '#3b82f6', width: 10, height: 10 }} />
    </div>
  );
}
