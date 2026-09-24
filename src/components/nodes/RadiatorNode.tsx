import { Handle, Position, useReactFlow } from '@xyflow/react';
import type { NodeProps } from '@xyflow/react';
import type { RadiatorNodeT, HydraNode, RadiatorData } from '../../types';
import { useHydraulics } from '../../context/HydraulicsContext';
import { useTimeline } from '../../context/SimTimelineContext';
import { formatPressure } from '../../utils/units';
import { radiatorEquilibriumTemp } from '../../engine/hydraulics';
import { getValveInsert } from '../../utils/valveInserts';

export function RadiatorNode({ data, selected, id }: NodeProps<RadiatorNodeT>) {
  // effectiveHydraulics already reflects the timeline point when one is selected
  const hydResult = useHydraulics();
  const hydRad = hydResult?.radiatorFlows.find(r => r.nodeId === id);
  // simRad carries simulation-only fields: room temperature and valve position
  const simRad = useTimeline().point?.radiators.find(r => r.nodeId === id);

  const { setNodes } = useReactFlow();
  const isDisabled = !!data.disabled;
  const valveInsert = getValveInsert(data.valveType);

  const handleToggle = (e: React.MouseEvent) => {
    e.stopPropagation();
    setNodes(ns => ns.map(n =>
      n.id === id
        ? { ...n, data: { ...n.data, disabled: !(n.data as RadiatorData).disabled } }
        : n
    ) as HydraNode[]);
  };

  return (
    <div
      className={`rounded-xl border-2 shadow-sm transition-all ${
        isDisabled
          ? 'bg-gray-50 border-gray-300 opacity-60'
          : selected
            ? 'bg-red-50 border-red-600 shadow-red-200 shadow-md'
            : 'bg-red-50 border-red-300'
      }`}
      style={{ width: 164 }}
    >
      <div className={`${isDisabled ? 'bg-gray-400' : 'bg-red-500'} text-white text-xs font-bold px-2 py-1 rounded-t-xl tracking-wide flex items-center gap-1`}>
        <span className="truncate flex-1">{data.label}</span>
        <button
          className="nodrag shrink-0 text-white/70 hover:text-white"
          onClick={handleToggle}
          title={isDisabled ? 'Aktivieren' : 'Deaktivieren'}
        >
          {isDisabled ? '○' : '●'}
        </button>
      </div>

      <div className="px-3 py-2">
        <div className="flex justify-center gap-0.5 mb-1.5">
          {[...Array(5)].map((_, i) => (
            <div key={i} className={`w-4 h-7 rounded-sm border ${isDisabled ? 'bg-gray-200 border-gray-300' : 'bg-red-200 border-red-300'}`} />
          ))}
        </div>
        <div className="text-xs text-center text-red-800 font-semibold">{data.nominalPower} W</div>
        <div className="text-xs text-center text-red-500">
          {valveInsert
            ? `${valveInsert.name} / ${data.valvePreset ?? valveInsert.presetCount}`
            : `kVs ${data.kVs}`}
          {' · '}{data.targetTemp} °C
        </div>

        {hydRad !== undefined && (
          <div className="mt-1 pt-1 border-t border-red-100 text-xs space-y-0.5 text-center">
            {/* Room temperature and valve position come from simulation timeline only */}
            {simRad && (
              <div className="text-blue-700 font-semibold">{simRad.roomTemp.toFixed(1)} °C Raum</div>
            )}
            {hydRad.heatW !== undefined && (
              <div className="text-green-700 font-medium">{hydRad.heatW.toFixed(0)} W</div>
            )}
            {/* Steady-state room temperature via EN 442 equilibrium: P_heat(T_room) = UA × (T_room − T_outside).
                Das Ventil darf dabei nicht als geschlossen gelten: bei kälterem Raum
                öffnet das Thermostat, deshalb wird die Kennlinie bei jedem
                Kandidaten für T_Raum ausgewertet. */}
            {hydResult?.outsideTemp != null && hydResult.supplyTempUsed != null && !data.disabled
             && hydRad.availablePressurePa > 0 && data.roomHeatLoss > 0 && !simRad && (
              <div
                className="text-purple-600"
                title="Gleichgewichtstemperatur (stationär): Heizleistung = Wärmeverlust des Raums, mit der Ventilstellung bei dieser Temperatur"
              >
                T∞ {radiatorEquilibriumTemp(
                  data,
                  hydResult.supplyTempUsed,
                  hydRad.availablePressurePa,
                  hydResult.outsideTemp,
                  data.roomHeatLoss,
                ).toFixed(1)} °C
              </div>
            )}
            {hydRad.returnTemp !== undefined && (
              <div className="text-amber-600">RL {hydRad.returnTemp.toFixed(1)} °C</div>
            )}
            <div className="text-indigo-600">{hydRad.flowM3h.toFixed(3)} m³/h</div>
            <div className="text-gray-500">Δp {formatPressure(hydRad.availablePressurePa)}</div>
            {simRad?.valvePos !== undefined && (
              <div className="flex items-center gap-1 justify-center">
                <div className="w-16 h-1.5 rounded bg-gray-200 overflow-hidden">
                  <div
                    className="h-full rounded"
                    style={{ width: `${simRad.valvePos * 100}%`, background: `hsl(${simRad.valvePos * 120}, 70%, 45%)` }}
                  />
                </div>
                <span className="text-gray-500">{(simRad.valvePos * 100).toFixed(0)}%</span>
              </div>
            )}
          </div>
        )}
      </div>
      <Handle type="target" position={Position.Left} style={{ background: '#10b981', width: 10, height: 10 }}
        title="Vorlauf ein (VL) – der Heizkreisrücklauf ist implizit" />
    </div>
  );
}
