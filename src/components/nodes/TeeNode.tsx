import { Handle, Position } from '@xyflow/react';
import type { NodeProps } from '@xyflow/react';
import type { TeeNodeT } from '../../types';
import { useHydraulics } from '../../context/HydraulicsContext';

export function TeeNode({ id, selected, data }: NodeProps<TeeNodeT>) {
  const hydraulics = useHydraulics();
  const returnTemp = hydraulics?.nodeReturnTemps.get(id);

  return (
    <div
      className={`rounded-lg border-2 bg-gray-100 shadow-sm flex flex-col items-center justify-center transition-shadow ${
        selected ? 'border-gray-600 shadow-md' : 'border-gray-400'
      }`}
      style={{ width: 62, minHeight: 56, paddingTop: 6, paddingBottom: 6 }}
      title={data.label}
    >
      <span className="font-bold text-xs text-gray-600 leading-none tracking-wide">{data.label.charAt(0)}</span>
      <span className="text-gray-400 text-xs leading-none truncate max-w-full px-1">{data.label.substring(1).slice(0, 4)}</span>
      {returnTemp !== undefined && (
        <span className="text-amber-600 text-xs leading-none mt-0.5">{returnTemp.toFixed(1)}°C</span>
      )}
      <Handle type="target" position={Position.Left} style={{ background: '#10b981', width: 10, height: 10 }} />
      {/* Single source handle – React Flow allows multiple edges from one handle */}
      <Handle type="source" id="out" position={Position.Right} style={{ background: '#3b82f6', width: 10, height: 10 }} />
      {/* Legacy handles kept invisible so existing saved networks render correctly */}
      <Handle type="source" id="a" position={Position.Right} style={{ opacity: 0, width: 0, height: 0, pointerEvents: 'none' }} />
      <Handle type="source" id="b" position={Position.Bottom} style={{ opacity: 0, width: 0, height: 0, pointerEvents: 'none' }} />
    </div>
  );
}
