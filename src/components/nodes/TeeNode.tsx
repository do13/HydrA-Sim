import { Handle, Position } from '@xyflow/react';
import type { NodeProps } from '@xyflow/react';
import type { TeeNodeT } from '../../types';
import { useHydraulics } from '../../context/HydraulicsContext';

export function TeeNode({ id, selected }: NodeProps<TeeNodeT>) {
  const hydraulics = useHydraulics();
  const returnTemp = hydraulics?.nodeReturnTemps.get(id);

  return (
    <div
      className={`rounded-lg border-2 bg-gray-100 shadow-sm flex flex-col items-center justify-center transition-shadow ${
        selected ? 'border-gray-600 shadow-md' : 'border-gray-400'
      }`}
      style={{ width: 62, minHeight: 56, paddingTop: 6, paddingBottom: 6 }}
    >
      <span className="font-bold text-xl text-gray-500 leading-none">T</span>
      {returnTemp !== undefined && (
        <span className="text-amber-600 text-xs leading-none mt-0.5">{returnTemp.toFixed(1)}°C</span>
      )}
      <Handle type="target" position={Position.Left} style={{ background: '#10b981', width: 10, height: 10 }} />
      <Handle type="source" id="a" position={Position.Right} style={{ background: '#3b82f6', width: 10, height: 10 }} />
      <Handle type="source" id="b" position={Position.Bottom} style={{ background: '#3b82f6', width: 10, height: 10 }} />
    </div>
  );
}
