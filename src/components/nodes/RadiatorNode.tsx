import { Handle, Position } from '@xyflow/react';
import type { NodeProps } from '@xyflow/react';
import type { RadiatorNodeT } from '../../types';
import { useHydraulics } from '../../context/HydraulicsContext';
import { useTimeline } from '../../context/SimTimelineContext';

export function RadiatorNode({ data, selected, id }: NodeProps<RadiatorNodeT>) {
  const hydraulics = useHydraulics();
  const { point } = useTimeline();

  // Prefer live simulation data at selected time; fall back to static hydraulic result
  const simRad = point?.radiators.find(r => r.nodeId === id);
  const hydRad = hydraulics?.radiatorFlows.find(r => r.nodeId === id);

  // Valve position colour band (0=blue, 0.5=yellow, 1=green)
  const vPos = simRad?.valvePos;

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

        {/* Simulation-time overlay */}
        {simRad && (
          <div className="mt-1 pt-1 border-t border-red-100 text-xs space-y-0.5 text-center">
            <div className="text-blue-700 font-semibold">{simRad.roomTemp.toFixed(1)} °C Raum</div>
            <div className="text-green-700 font-medium">{simRad.heatW.toFixed(0)} W</div>
            <div className="text-amber-600">RL {simRad.returnTemp.toFixed(1)} °C</div>
            <div className="text-indigo-600">{simRad.flowM3h.toFixed(3)} m³/h</div>
            {vPos !== undefined && (
              <div className="flex items-center gap-1 justify-center">
                <div className="w-16 h-1.5 rounded bg-gray-200 overflow-hidden">
                  <div
                    className="h-full rounded transition-all"
                    style={{
                      width: `${vPos * 100}%`,
                      background: `hsl(${vPos * 120}, 70%, 45%)`,
                    }}
                  />
                </div>
                <span className="text-gray-500">{(vPos * 100).toFixed(0)}%</span>
              </div>
            )}
          </div>
        )}

        {/* Static hydraulic result (when no timeline selected) */}
        {!simRad && hydRad !== undefined && (
          <div className="mt-1 pt-1 border-t border-red-100 text-xs space-y-0.5 text-center">
            <div className="text-indigo-600 font-medium">{hydRad.flowM3h.toFixed(3)} m³/h</div>
            {hydRad.heatW !== undefined && (
              <div className="text-green-700 font-medium">{hydRad.heatW.toFixed(0)} W Ist</div>
            )}
            {hydRad.returnTemp !== undefined && (
              <div className="text-amber-600">RL {hydRad.returnTemp.toFixed(1)} °C</div>
            )}
            <div className="text-gray-500">Δp {(hydRad.availablePressurePa / 1000).toFixed(2)} kPa</div>
          </div>
        )}
      </div>
      <Handle type="target" position={Position.Left} style={{ background: '#10b981', width: 10, height: 10 }} />
    </div>
  );
}
