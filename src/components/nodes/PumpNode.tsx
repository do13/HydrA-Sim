import { Handle, Position } from '@xyflow/react';
import type { NodeProps } from '@xyflow/react';
import type { PumpNodeT } from '../../types';
import { useHydraulics } from '../../context/HydraulicsContext';
import { formatPressure } from '../../utils/units';

export function PumpNode({ id, data, selected }: NodeProps<PumpNodeT>) {
  const hydraulics = useHydraulics();
  const returnTemp = hydraulics?.nodeReturnTemps.get(id);
  
  let desc: string;
  if (data.mode === 'constant-pressure') {
    desc = formatPressure(data.constantPressure);
  } else if (data.mode === 'constant-flow') {
    desc = `${data.constantFlow} m³/h`;
  } else {
    // efficiency-curve mode
    desc = `${(data.maxHead ?? 6).toFixed(1)}m/${(data.maxPower ?? 40)}W`;
  }

  return (
    <div
      className={`rounded-xl border-2 bg-orange-50 shadow-sm transition-shadow ${
        selected ? 'border-orange-600 shadow-orange-200 shadow-md' : 'border-orange-300'
      }`}
      style={{ width: 148 }}
    >
      <div className="bg-orange-500 text-white text-xs font-bold px-2 py-1 rounded-t-xl text-center tracking-wide">
        {data.label}
      </div>
      <div className="px-3 py-2 text-center">
        <div className="text-2xl mb-1">⚙️</div>
        <div className="text-sm font-semibold text-orange-800">{desc}</div>
        <div className="text-xs text-orange-400">
          {data.mode === 'constant-pressure'
            ? 'Δp konstant'
            : data.mode === 'constant-flow'
            ? 'V̇ konstant'
            : 'Hocheffizienz'}
        </div>
        {returnTemp !== undefined && (
          <div className="text-xs text-amber-600">RL {returnTemp.toFixed(1)} °C</div>
        )}
      </div>
      <Handle type="target" position={Position.Left} style={{ background: '#10b981', width: 10, height: 10 }} />
      <Handle type="source" position={Position.Right} style={{ background: '#3b82f6', width: 10, height: 10 }} />
    </div>
  );
}
