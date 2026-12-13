import { Handle, Position, useReactFlow } from '@xyflow/react';
import type { NodeProps } from '@xyflow/react';
import type { RadiatorNodeT, HydraNode, RadiatorData } from '../../types';
import { useHydraulics } from '../../context/HydraulicsContext';
import { useTimeline } from '../../context/SimTimelineContext';
import { formatPressure } from '../../utils/units';
import { radiatorEquilibriumTemp, valveControlOf } from '../../engine/hydraulics';
import { formatValveSetting, getValveInsert } from '../../utils/valveInserts';
import { isFloorHeating, floorParams, floorPartOf, FLOOR_SURFACE_MAX_TEMP } from '../../engine/floorHeating';
import { getFitting, fittingMaxSetting, formatFittingSetting } from '../../utils/fittings';
import type { RadiatorData as RadiatorDataT } from '../../types';

/** Kurzanzeige der Rücklaufverschraubung, z. B. „1,5 U". */
function lockshieldText(d: RadiatorDataT): string | undefined {
  const f = getFitting(d.lockshield?.type);
  return f ? formatFittingSetting(d.lockshield?.setting ?? fittingMaxSetting(f)) : undefined;
}

const CONTROL_LABEL = { thermostat: '', 'on-off': 'Stellantrieb', open: 'ungeregelt' } as const;

export function RadiatorNode({ data, selected, id }: NodeProps<RadiatorNodeT>) {
  // effectiveHydraulics already reflects the timeline point when one is selected
  const hydResult = useHydraulics();
  const hydRad = hydResult?.radiatorFlows.find(r => r.nodeId === id);
  // simRad carries simulation-only fields: room temperature and valve position
  const simRad = useTimeline().point?.radiators.find(r => r.nodeId === id);

  const { setNodes } = useReactFlow();
  const isDisabled = !!data.disabled;
  const valveInsert = getValveInsert(data.valveType);
  const isFloor = isFloorHeating(data);
  // Heizkörper mit Rücklauf-Fußbodenheizung im selben Raum
  const returnFloor = !isFloor ? floorPartOf(data) : undefined;
  const control = valveControlOf(data);
  // Farbschema: Heizkörper rot, Fußbodenheizung orange
  const c = isFloor
    ? { bg: 'bg-orange-50', border: 'border-orange-300', borderSel: 'border-orange-600 shadow-orange-200', head: 'bg-orange-500', text: 'text-orange-800', sub: 'text-orange-600', line: 'border-orange-100' }
    : { bg: 'bg-red-50', border: 'border-red-300', borderSel: 'border-red-600 shadow-red-200', head: 'bg-red-500', text: 'text-red-800', sub: 'text-red-500', line: 'border-red-100' };
  // Vorlauf am Verbraucher: hinter einem Mischer dessen Mischtemperatur
  const supplyHere = hydRad?.supplyTemp ?? hydResult?.supplyTempUsed;
  const surfaceTemp = simRad?.surfaceTemp ?? hydRad?.surfaceTemp;
  const screedTemp = simRad?.screedTemp ?? hydRad?.screedTemp;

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
            ? `${c.bg} ${c.borderSel} shadow-md`
            : `${c.bg} ${c.border}`
      }`}
      style={{ width: 164 }}
    >
      <div className={`${isDisabled ? 'bg-gray-400' : c.head} text-white text-xs font-bold px-2 py-1 rounded-t-xl tracking-wide flex items-center gap-1`}>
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
        {typeof data.room === 'string' && data.room.trim() && (
          <div className={`text-[10px] text-center font-semibold ${c.sub} -mt-0.5 mb-1 truncate`} title="Raum – Heizflächen mit gleichem Raumnamen teilen sich die Raumtemperatur">
            ⌂ {data.room.trim()}
          </div>
        )}
        {isFloor ? (
          // Symbol: Rohrschlange im Estrich
          <svg width="96" height="28" viewBox="0 0 96 28" className="mx-auto mb-1.5" aria-hidden>
            <rect x="1" y="1" width="94" height="26" rx="3" className={isDisabled ? 'fill-gray-200' : 'fill-orange-100'} stroke={isDisabled ? '#d1d5db' : '#fdba74'} />
            <path d="M6 7 H90 V14 H6 V21 H90" fill="none" stroke={isDisabled ? '#9ca3af' : '#f97316'} strokeWidth="2" />
          </svg>
        ) : (
          <div className="flex justify-center gap-0.5 mb-1.5">
            {[...Array(5)].map((_, i) => (
              <div key={i} className={`w-4 h-7 rounded-sm border ${isDisabled ? 'bg-gray-200 border-gray-300' : 'bg-red-200 border-red-300'}`} />
            ))}
          </div>
        )}
        <div className={`text-xs text-center ${c.text} font-semibold`}>
          {isFloor
            ? `${data.floorArea ?? floorParams(data).area} m² · VA ${data.pipeSpacingCm ?? 15} cm${data.floorSystem === 'milled' ? ' · gefräst' : ''}`
            : `${data.nominalPower} W${data.catalog ? ` · ${data.catalog.type} ${data.catalog.heightMm}×${data.catalog.lengthMm}` : ''}`}
        </div>
        <div className={`text-xs text-center ${c.sub}`}>
          {valveInsert
            ? `${valveInsert.name} / ${formatValveSetting(valveInsert, data.valvePreset, data.valveFlowSettingLpm)}`
            : `kVs ${data.kVs}`}
          {lockshieldText(data) && <> · RL {lockshieldText(data)}</>}
          {' · '}{data.targetTemp} °C
          {CONTROL_LABEL[control] && <> · {CONTROL_LABEL[control]}</>}
        </div>

        {hydRad !== undefined && (
          <div className={`mt-1 pt-1 border-t ${c.line} text-xs space-y-0.5 text-center`}>
            {/* Room temperature and valve position come from simulation timeline only */}
            {simRad && (
              <div className="text-blue-700 font-semibold">{simRad.roomTemp.toFixed(1)} °C Raum</div>
            )}
            {hydRad.heatW !== undefined && (
              <div className="text-green-700 font-medium">
                {(simRad ? simRad.roomHeatW : (hydRad.roomHeatW ?? hydRad.heatW)).toFixed(0)} W
                {isFloor && simRad && <span className="text-gray-400 font-normal" title="aus dem Heizwasser"> (Wasser {simRad.heatW.toFixed(0)})</span>}
              </div>
            )}
            {returnFloor && (
              <div className="text-orange-700" title="Rücklauf-Fußbodenheizung (gleicher Raum): Vorlauf = Rücklauf Heizkörper">
                + FBH {returnFloor.floorArea ?? 0} m²
                {(simRad?.radiatorReturnTemp ?? hydRad.radiatorReturnTemp) !== undefined && (
                  <> · VL {(simRad?.radiatorReturnTemp ?? hydRad.radiatorReturnTemp)!.toFixed(1)} °C</>
                )}
                {(simRad?.rtbPos ?? hydRad.rtbPos) !== undefined && (
                  <> · RTB {Math.round((simRad?.rtbPos ?? hydRad.rtbPos)! * 100)} %</>
                )}
              </div>
            )}
            {(isFloor || returnFloor) && screedTemp !== undefined && (
              <div className="text-orange-700" title="Estrich- / mittlere Oberflächentemperatur">
                Estrich {screedTemp.toFixed(1)} · Boden{' '}
                <span className={surfaceTemp !== undefined && surfaceTemp > FLOOR_SURFACE_MAX_TEMP ? 'text-red-600 font-semibold' : ''}>
                  {surfaceTemp?.toFixed(1)} °C
                </span>
              </div>
            )}
            {/* Steady-state room temperature via EN 442 equilibrium: P_heat(T_room) = UA × (T_room − T_outside).
                Das Ventil darf dabei nicht als geschlossen gelten: bei kälterem Raum
                öffnet das Thermostat, deshalb wird die Kennlinie bei jedem
                Kandidaten für T_Raum ausgewertet. */}
            {hydResult?.outsideTemp != null && supplyHere != null && !data.disabled
             && hydRad.availablePressurePa > 0 && data.roomHeatLoss > 0 && !simRad && (
              <div
                className="text-purple-600"
                title="Gleichgewichtstemperatur (stationär): Heizleistung = Wärmeverlust des Raums, mit der Ventilstellung bei dieser Temperatur"
              >
                T∞ {radiatorEquilibriumTemp(
                  data,
                  supplyHere,
                  hydRad.availablePressurePa,
                  hydResult.outsideTemp,
                  data.roomHeatLoss,
                ).toFixed(1)} °C
              </div>
            )}
            {hydRad.returnTemp !== undefined && (
              <div className="text-amber-600">
                {hydRad.circuitId && supplyHere != null && <span className="text-red-500">VL {supplyHere.toFixed(1)} · </span>}
                RL {hydRad.returnTemp.toFixed(1)} °C
              </div>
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
