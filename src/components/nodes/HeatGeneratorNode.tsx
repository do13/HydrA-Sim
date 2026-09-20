import { Handle, Position } from '@xyflow/react';
import type { NodeProps } from '@xyflow/react';
import type { HeatGeneratorNodeT, HeatGeneratorData } from '../../types';
import { useHydraulics } from '../../context/HydraulicsContext';
import { useTimeline } from '../../context/SimTimelineContext';
import { formatPressure } from '../../utils/units';

export function HeatGeneratorNode({ data, selected, id }: NodeProps<HeatGeneratorNodeT>) {
  const d = data as HeatGeneratorData;
  const hydraulics = useHydraulics();
  const timeline = useTimeline();

  // Show live simulation state if available
  const bufSnap = timeline.point?.buffer;
  const isLocked  = bufSnap?.lockoutActive ?? false;
  const powerPct  = bufSnap?.generatorPowerPercent ?? null;
  const isOn      = bufSnap?.generatorOn ?? null;
  const genFlowM3h = bufSnap?.generatorFlowM3h ?? bufSnap?.primaryFlowM3h ?? null;
  const genVL = bufSnap?.generatorSupplyTemp;
  const genRL = bufSnap?.generatorReturnTemp;
  const supplyPressure = hydraulics?.nodePressures.get(id);

  const modeLabel: Record<HeatGeneratorData['mode'], string> = {
    variable: 'Variable Leistung',
    'on-off': 'Ein/Aus',
    constant: 'Konstant',
  };

  const statusColor = isLocked
    ? 'text-gray-400'
    : isOn === false
    ? 'text-blue-400'
    : 'text-orange-500';

  const statusText = isLocked
    ? '🔒 Gesperrt'
    : powerPct !== null
    ? `${powerPct.toFixed(0)} %`
    : modeLabel[d.mode];

  return (
    <div
      className={`rounded-xl border-2 shadow-sm transition-shadow ${
        selected ? 'border-orange-600 shadow-md shadow-orange-100' : 'border-orange-400'
      }`}
      style={{ width: 150, background: 'linear-gradient(to bottom, #fff7ed, #fef3c7)' }}
    >
      {/* Header */}
      <div className="bg-orange-600 text-white text-xs font-bold px-2 py-1 rounded-t-xl text-center tracking-wide truncate">
        {d.label}
      </div>

      {/* Body */}
      <div className="px-3 py-1.5 text-center">
        <div className="text-lg leading-none mb-0.5">🔥</div>
        <div className="text-xs text-gray-600 mb-0.5">{modeLabel[d.mode]}</div>
        <div className={`text-sm font-semibold ${statusColor}`}>{statusText}</div>
        <div className="text-xs text-gray-500 mt-0.5">
          {(d.maxPower / 1000).toFixed(1)} kW max
        </div>
        {genVL != null && genRL != null && (
          <div className="text-xs mt-0.5 tabular-nums">
            <span className="text-red-500 font-medium">VL {genVL.toFixed(1)}</span>
            <span className="text-gray-400"> / </span>
            <span className="text-blue-600 font-medium">RL {genRL.toFixed(1)} °C</span>
          </div>
        )}
        {genFlowM3h != null && (
          <div className="text-xs text-indigo-600 font-medium mt-0.5">
            ⚙ {genFlowM3h.toFixed(2)} m³/h
          </div>
        )}
        {supplyPressure !== undefined && (
          <div className="text-xs text-gray-400 mt-0.5">
            {formatPressure(supplyPressure)}
          </div>
        )}
      </div>

      {/* cold-in: receives cold return (left) – all-source so draggable */}
      <Handle
        id="cold-in"
        type="source"
        position={Position.Left}
        style={{ top: '65%', background: '#3b82f6', width: 10, height: 10 }}
        title="Kalt-Eingang (Primärrücklauf)"
      />

      {/* hot-out: sends hot supply (right) */}
      <Handle
        id="hot-out"
        type="source"
        position={Position.Right}
        style={{ top: '35%', background: '#ea580c', width: 10, height: 10 }}
        title="Warm-Ausgang (Primärvorlauf)"
      />
    </div>
  );
}
