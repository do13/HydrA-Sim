import { useState } from 'react';
import { ExternalHeatModal } from './ExternalHeatModal';
import type { GlobalParams, HydraNodeKind } from '../types';
import { MBAR, mbarToPa, paToMbar } from '../utils/units';

const NODE_ITEMS: { kind: HydraNodeKind; label: string; icon: string; colorCls: string }[] = [
  { kind: 'source',         label: 'Wärmequelle',     icon: '🔥', colorCls: 'bg-blue-50 border-blue-300 text-blue-700 hover:bg-blue-100' },
  { kind: 'heat-generator', label: 'Wärmeerzeuger',   icon: '🔥', colorCls: 'bg-orange-50 border-orange-300 text-orange-700 hover:bg-orange-100' },
  { kind: 'buffer',         label: 'Pufferspeicher',  icon: '🛢',  colorCls: 'bg-cyan-50 border-cyan-300 text-cyan-700 hover:bg-cyan-100' },
  { kind: 'buffer-source',  label: 'Puffer (Legacy)', icon: '🛢',  colorCls: 'bg-gray-100 border-gray-300 text-gray-500 hover:bg-gray-200' },
  { kind: 'pump',           label: 'Pumpe',            icon: '⚙️', colorCls: 'bg-orange-50 border-orange-300 text-orange-700 hover:bg-orange-100' },
  { kind: 'tee',            label: 'Junction',         icon: '◇',  colorCls: 'bg-gray-100 border-gray-300 text-gray-700 hover:bg-gray-200' },
  { kind: 'radiator',       label: 'Heizkörper',       icon: '▦',  colorCls: 'bg-red-50 border-red-300 text-red-700 hover:bg-red-100' },
  { kind: 'flow-bypass',    label: 'Überströmventil',  icon: '↩',  colorCls: 'bg-teal-50 border-teal-300 text-teal-700 hover:bg-teal-100' },
];

interface ToolbarProps {
  globalParams: GlobalParams;
  onUpdateGlobal: (partial: Partial<GlobalParams>) => void;
  onComputeKvs: () => void;
  onGenerateShareLink: () => void;
}

function NumField({
  label, value, onChange, min, max, step, unit,
}: {
  label: string; value: number; onChange: (v: number) => void;
  min?: number; max?: number; step?: number; unit?: string;
}) {
  return (
    <label className="block">
      <span className="text-xs text-gray-500">{label}</span>
      <div className="flex items-center gap-1 mt-0.5">
        <input
          type="number"
          value={value}
          min={min} max={max} step={step}
          onChange={e => { const v = parseFloat(e.target.value); if (!isNaN(v)) onChange(v); }}
          className="nodrag w-full border border-gray-300 rounded px-2 py-1 text-sm focus:outline-none focus:ring-1 focus:ring-blue-400"
        />
        {unit && <span className="text-xs text-gray-400 shrink-0">{unit}</span>}
      </div>
    </label>
  );
}

export function Toolbar({ globalParams, onUpdateGlobal, onComputeKvs, onGenerateShareLink }: ToolbarProps) {
  const [showHeatModal, setShowHeatModal] = useState(false);

  const onDragStart = (e: React.DragEvent, kind: HydraNodeKind) => {
    e.dataTransfer.setData('application/hydra-node', kind);
    e.dataTransfer.effectAllowed = 'move';
  };

  return (
    <aside className="w-52 bg-white border-r border-gray-200 flex flex-col p-3 gap-2 overflow-y-auto shrink-0">
      <h3 className="text-xs font-bold text-gray-500 uppercase tracking-wider">Elemente</h3>
      <p className="text-xs text-gray-400 -mt-1">Ziehen auf die Zeichenfläche</p>

      {NODE_ITEMS.map(item => (
        <div
          key={item.kind}
          draggable
          onDragStart={e => onDragStart(e, item.kind)}
          className={`flex items-center gap-2.5 border rounded-lg px-3 py-2 cursor-grab active:cursor-grabbing select-none transition-colors ${item.colorCls}`}
        >
          <span className="text-base w-5 text-center">{item.icon}</span>
          <span className="text-sm font-medium">{item.label}</span>
        </div>
      ))}

      <div className="border-t border-gray-200 mt-1 pt-3 space-y-2.5">
        <h3 className="text-xs font-bold text-gray-500 uppercase tracking-wider">Globale Parameter</h3>
        <NumField
          label="Außentemperatur"
          value={globalParams.outsideTemp}
          onChange={v => onUpdateGlobal({ outsideTemp: v })}
          min={-30} max={30}
          unit="°C"
        />
        <NumField
          label="Auslegungstemperatur VL"
          value={globalParams.designSupplyTemp ?? 70}
          onChange={v => onUpdateGlobal({ designSupplyTemp: v })}
          min={20} max={100} step={1}
          unit="°C"
        />
        <NumField
          label="Simulationsdauer"
          value={globalParams.simDuration}
          onChange={v => onUpdateGlobal({ simDuration: v })}
          min={60} max={86400} step={60}
          unit="s"
        />
        <NumField
          label="Zeitschritt"
          value={globalParams.timeStep}
          onChange={v => onUpdateGlobal({ timeStep: v })}
          min={1} max={300} step={1}
          unit="s"
        />
        <NumField
          label="Thermostat-Trägheit"
          value={globalParams.valveActuatorTime}
          onChange={v => onUpdateGlobal({ valveActuatorTime: v })}
          min={0} max={3600} step={30}
          unit="s"
        />
      </div>

      <div className="border-t border-gray-200 mt-1 pt-3 space-y-2.5">
        <h3 className="text-xs font-bold text-gray-500 uppercase tracking-wider">kVs Berechnung</h3>
        <p className="text-xs text-gray-400 -mt-1">Grenzen für automatischen kVs-Abgleich</p>
        <NumField
          label="Max. Δp Heizfläche"
          value={paToMbar(globalParams.kvsMaxDpRadiator)}
          onChange={v => onUpdateGlobal({ kvsMaxDpRadiator: mbarToPa(v) })}
          min={5} max={1000} step={5}
          unit={MBAR}
        />
        <NumField
          label="Max. Volumenstrom"
          value={globalParams.kvsMaxFlowRadiator}
          onChange={v => onUpdateGlobal({ kvsMaxFlowRadiator: v })}
          min={0.01} max={5} step={0.05}
          unit="m³/h"
        />
        <NumField
          label="Min. Spreizung"
          value={globalParams.kvsMinSpread}
          onChange={v => onUpdateGlobal({ kvsMinSpread: v })}
          min={1} max={30} step={0.5}
          unit="K"
        />
        <button
          onClick={onComputeKvs}
          className="w-full bg-violet-600 hover:bg-violet-500 text-white font-semibold py-1.5 rounded-lg text-sm transition-colors"
          title="kVs aller Heizkörper auf Auslegungspunkt setzen"
        >
          ⚙ kVs berechnen
        </button>
      </div>

      <div className="border-t border-gray-200 mt-1 pt-3 space-y-2.5">
        <h3 className="text-xs font-bold text-gray-500 uppercase tracking-wider">Fremdwärmequellen</h3>
        <button
          onClick={() => setShowHeatModal(true)}
          className="w-full bg-amber-600 hover:bg-amber-500 text-white font-semibold py-1.5 rounded-lg text-sm transition-colors"
          title="Fremdwärmequellen definieren und verwalten"
        >
          ⚡ Verwalten
        </button>
        <p className="text-xs text-gray-500">
          {globalParams.externalHeatSources.length} Quelle{globalParams.externalHeatSources.length !== 1 ? 'n' : ''}
        </p>
      </div>

      <div className="border-t border-gray-200 mt-1 pt-3 space-y-2.5">
        <h3 className="text-xs font-bold text-gray-500 uppercase tracking-wider">Teilen</h3>
        <button
          onClick={onGenerateShareLink}
          className="w-full bg-pink-600 hover:bg-pink-500 text-white font-semibold py-1.5 rounded-lg text-sm transition-colors"
          title="Aktuellen Zustand als Link kopieren"
        >
          🔗 Link-Share
        </button>
        <p className="text-xs text-gray-500">Zustand in der URL speichern</p>
      </div>

      {showHeatModal && (
        <ExternalHeatModal
          sources={globalParams.externalHeatSources}
          onUpdate={sources => onUpdateGlobal({ externalHeatSources: sources })}
          onClose={() => setShowHeatModal(false)}
        />
      )}
    </aside>
  );
}
