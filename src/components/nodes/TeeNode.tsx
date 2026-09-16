import { Handle, Position } from '@xyflow/react';
import type { NodeProps } from '@xyflow/react';
import type { TeeNodeT } from '../../types';

export function TeeNode({ selected }: NodeProps<TeeNodeT>) {
  return (
    <div
      className={`rounded-lg border-2 bg-gray-100 shadow-sm flex items-center justify-center font-bold text-xl text-gray-500 transition-shadow ${
        selected ? 'border-gray-600 shadow-md' : 'border-gray-400'
      }`}
      style={{ width: 56, height: 56 }}
    >
      T
      <Handle type="target" position={Position.Left} style={{ background: '#10b981', width: 10, height: 10 }} />
      <Handle type="source" id="a" position={Position.Right} style={{ background: '#3b82f6', width: 10, height: 10 }} />
      <Handle type="source" id="b" position={Position.Bottom} style={{ background: '#3b82f6', width: 10, height: 10 }} />
    </div>
  );
}
