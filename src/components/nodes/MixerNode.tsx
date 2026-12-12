import { Handle, Position } from '@xyflow/react';
import type { NodeProps } from '@xyflow/react';
import type { MixerNodeT } from '../../types';
import { useHydraulics } from '../../context/HydraulicsContext';
import { useTimeline } from '../../context/SimTimelineContext';
import { formatPressure } from '../../utils/units';

/**
 * Mischerkreis (3-Wege-Mischer + Kreispumpe). Links: Primärvorlauf ein,
 * rechts: gemischter Vorlauf zum Sekundärkreis. Der Rücklauf ist implizit.
 */
export function MixerNode({ data, selected, id }: NodeProps<MixerNodeT>) {
  const hydMixer = useHydraulics()?.mixers?.find(m => m.nodeId === id);
  const simMixer = useTimeline().point?.mixers?.find(m => m.nodeId === id);
  const valvePos = simMixer?.valvePos ?? hydMixer?.valvePos;

  return (
    <div
      className={`rounded-xl border-2 shadow-sm transition-all ${
        selected ? 'bg-violet-50 border-violet-600 shadow-violet-200 shadow-md' : 'bg-violet-50 border-violet-300'
      }`}
      style={{ width: 156 }}
    >
      <div className="bg-violet-500 text-white text-xs font-bold px-2 py-1 rounded-t-xl tracking-wide truncate">
        {data.label}
      </div>
      <div className="px-3 py-2 text-xs text-center">
        {/* Symbol: 3-Wege-Mischer mit Pumpe */}
        <svg width="64" height="28" viewBox="0 0 64 28" className="mx-auto mb-1" aria-hidden>
          <polygon points="4,6 20,14 4,22" fill="#c4b5fd" stroke="#7c3aed" />
          <polygon points="36,6 20,14 36,22" fill="#c4b5fd" stroke="#7c3aed" />
          <polygon points="12,27 20,14 28,27" fill="#ddd6fe" stroke="#7c3aed" />
          <circle cx="50" cy="14" r="9" fill="#ede9fe" stroke="#7c3aed" />
          <polygon points="46,9 46,19 56,14" fill="#7c3aed" />
        </svg>
        <div className="text-violet-800 font-semibold">Soll {data.targetTemp} °C</div>
        {hydMixer && (
          <div className="mt-1 pt-1 border-t border-violet-100 space-y-0.5">
            <div className="text-red-600 font-medium" title="Gemischte Vorlauftemperatur">
              VL {(simMixer?.supplyTemp ?? hydMixer.supplyTemp).toFixed(1)} °C
            </div>
            <div className="text-amber-600">RL {(simMixer?.returnTemp ?? hydMixer.returnTemp).toFixed(1)} °C</div>
            <div className="text-indigo-600" title="Primär (aus dem Hauptkreis) / Sekundär (Mischerpumpe)">
              {(simMixer?.primaryFlowM3h ?? hydMixer.primaryFlowM3h).toFixed(3)} / {(simMixer?.secondaryFlowM3h ?? hydMixer.secondaryFlowM3h).toFixed(3)} m³/h
            </div>
            <div className="text-gray-500">Pumpe {formatPressure(hydMixer.pumpPressurePa)}</div>
            {valvePos !== undefined && (
              <div className="flex items-center gap-1 justify-center" title="Mischerstellung (Anteil Primärvorlauf)">
                <div className="w-16 h-1.5 rounded bg-gray-200 overflow-hidden">
                  <div className="h-full rounded bg-violet-500" style={{ width: `${valvePos * 100}%` }} />
                </div>
                <span className="text-gray-500">{(valvePos * 100).toFixed(0)}%</span>
              </div>
            )}
          </div>
        )}
      </div>
      <Handle type="target" id="in" position={Position.Left} style={{ background: '#10b981', width: 10, height: 10 }}
        title="Primärvorlauf ein – der Mischerrücklauf ist implizit" />
      <Handle type="source" id="out" position={Position.Right} style={{ background: '#7c3aed', width: 10, height: 10 }}
        title="Gemischter Vorlauf zum Heizkreis (z. B. Fußbodenheizungsverteiler)" />
    </div>
  );
}
