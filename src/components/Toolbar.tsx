import { useState } from 'react';
import { ExternalHeatModal } from './ExternalHeatModal';
import type { GlobalParams, HydraNodeKind, KvsSnapshot } from '../types';
import { MBAR, mbarToPa, paToMbar } from '../utils/units';
import { DEFAULT_DESIGN_DEVIATION_K } from '../utils/valveInserts';
import { NumberInput } from './NumberInput';

const NODE_ITEMS: { kind: HydraNodeKind; label: string; icon: string; colorCls: string }[] = [
  { kind: 'source',         label: 'Wärmequelle',     icon: '🔥', colorCls: 'bg-blue-50 border-blue-300 text-blue-700 hover:bg-blue-100' },
  { kind: 'heat-generator', label: 'Wärmeerzeuger',   icon: '🔥', colorCls: 'bg-orange-50 border-orange-300 text-orange-700 hover:bg-orange-100' },
  { kind: 'buffer',         label: 'Pufferspeicher',  icon: '🛢',  colorCls: 'bg-cyan-50 border-cyan-300 text-cyan-700 hover:bg-cyan-100' },
  { kind: 'pump',           label: 'Pumpe',            icon: '⚙️', colorCls: 'bg-orange-50 border-orange-300 text-orange-700 hover:bg-orange-100' },
  { kind: 'tee',            label: 'Junction',         icon: '◇',  colorCls: 'bg-gray-100 border-gray-300 text-gray-700 hover:bg-gray-200' },
  { kind: 'radiator',       label: 'Heizkörper',       icon: '▦',  colorCls: 'bg-red-50 border-red-300 text-red-700 hover:bg-red-100' },
  { kind: 'floor-heating',  label: 'Fußbodenheizung',  icon: '≋',  colorCls: 'bg-orange-50 border-orange-300 text-orange-700 hover:bg-orange-100' },
  { kind: 'mixer',          label: 'Mischerkreis',     icon: '⋈',  colorCls: 'bg-violet-50 border-violet-300 text-violet-700 hover:bg-violet-100' },
  { kind: 'flow-bypass',    label: 'Überströmventil',  icon: '↩',  colorCls: 'bg-teal-50 border-teal-300 text-teal-700 hover:bg-teal-100' },
];

interface ToolbarProps {
  globalParams: GlobalParams;
  onUpdateGlobal: (partial: Partial<GlobalParams>) => void;
  onComputeKvs: () => void;
  onGenerateShareLink: () => void;
  onCreateKvsSnapshot: (name: string) => void;
  onApplyKvsSnapshot: (snapshot: KvsSnapshot) => void;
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
        <NumberInput
          value={value} onChange={onChange} min={min} max={max} step={step}
          className="nodrag w-full border border-gray-300 rounded px-2 py-1 text-sm focus:outline-none focus:ring-1 focus:ring-blue-400"
        />
        {unit && <span className="text-xs text-gray-400 shrink-0">{unit}</span>}
      </div>
    </label>
  );
}

export function Toolbar({ globalParams, onUpdateGlobal, onComputeKvs, onGenerateShareLink, onCreateKvsSnapshot, onApplyKvsSnapshot }: ToolbarProps) {
  const [showHeatModal, setShowHeatModal] = useState(false);
  const [selectedSnapshotId, setSelectedSnapshotId] = useState('');
  const [newSnapshotName, setNewSnapshotName] = useState('');

  const snapshots = globalParams.kvsSnapshots ?? [];
  const selectedSnapshot = snapshots.find(s => s.id === selectedSnapshotId) ?? null;

  const handleCreate = () => {
    const name = newSnapshotName.trim();
    if (!name) return;
    onCreateKvsSnapshot(name);
    setNewSnapshotName('');
  };

  const handleDelete = () => {
    if (!selectedSnapshotId) return;
    onUpdateGlobal({ kvsSnapshots: snapshots.filter(s => s.id !== selectedSnapshotId) });
    setSelectedSnapshotId('');
  };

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
        <h3 className="text-xs font-bold text-gray-500 uppercase tracking-wider">Ventilauslegung</h3>
        <p className="text-xs text-gray-400 -mt-1">Grenzen und Regeldifferenz für die Auslegung</p>
        <NumField
          label="Auslegungs-Regeldifferenz"
          value={globalParams.kvsDesignDeviationK ?? DEFAULT_DESIGN_DEVIATION_K}
          onChange={v => onUpdateGlobal({ kvsDesignDeviationK: v })}
          min={0.5} max={4} step={0.5}
          unit="K"
        />
        <p className="text-xs text-gray-400 -mt-1">
          Raumtemperatur, bei der die Voreinstellung den Auslegungsvolumenstrom liefern muss
          (= bleibende Regelabweichung)
        </p>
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
        <NumField
          label="Min. Spreizung Fußbodenheizung"
          value={globalParams.kvsMinSpreadFloor ?? 5}
          onChange={v => onUpdateGlobal({ kvsMinSpreadFloor: v })}
          min={1} max={15} step={0.5}
          unit="K"
        />
        <label className="flex items-center gap-2 text-xs text-gray-600">
          <input
            type="checkbox"
            checked={(globalParams.designSpreadK ?? 0) > 0}
            onChange={e => onUpdateGlobal({ designSpreadK: e.target.checked ? 5 : undefined })}
          />
          Auf Spreizung auslegen (Volumenstrom = Last / Spreizung)
        </label>
        {(globalParams.designSpreadK ?? 0) > 0 && (
          <NumField
            label="Auslegungsspreizung"
            value={globalParams.designSpreadK ?? 5}
            onChange={v => onUpdateGlobal({ designSpreadK: v })}
            min={1} max={20} step={0.5}
            unit="K"
          />
        )}
        <button
          onClick={onComputeKvs}
          className="w-full bg-violet-600 hover:bg-violet-500 text-white font-semibold py-1.5 rounded-lg text-sm transition-colors"
          title="Ventileinsatz und Voreinstellung aller Heizkörper auf den Auslegungspunkt setzen"
        >
          ⚙ Voreinstellungen auslegen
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

      <div className="border-t border-gray-200 mt-1 pt-3 space-y-2">
        <h3 className="text-xs font-bold text-gray-500 uppercase tracking-wider">kVs-Snapshots</h3>
        <p className="text-xs text-gray-400 -mt-1">
          Zieltemperatur, Ventileinsatz, kV-Wert und Voreinstellung speichern
        </p>

        {/* Existing snapshots */}
        <div className="flex gap-1">
          <select
            value={selectedSnapshotId}
            onChange={e => setSelectedSnapshotId(e.target.value)}
            className="nodrag flex-1 min-w-0 border border-gray-300 rounded px-2 py-1 text-xs"
          >
            <option value="">— Snapshot wählen —</option>
            {snapshots.map(s => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
        </div>
        <div className="flex gap-1">
          <button
            onClick={() => selectedSnapshot && onApplyKvsSnapshot(selectedSnapshot)}
            disabled={!selectedSnapshot}
            className="nodrag flex-1 bg-indigo-500 hover:bg-indigo-400 disabled:opacity-40 text-white font-semibold py-1 rounded text-xs transition-colors"
            title="Gespeicherte Zieltemperatur, Ventileinsatz, kV-Wert und Voreinstellung auf alle Heizkörper laden"
          >
            ↓ Laden
          </button>
          <button
            onClick={handleDelete}
            disabled={!selectedSnapshot}
            className="nodrag px-2 bg-red-100 hover:bg-red-200 disabled:opacity-40 text-red-700 font-semibold py-1 rounded text-xs transition-colors"
            title="Gewählten Snapshot löschen"
          >
            🗑
          </button>
        </div>

        {/* Create new snapshot */}
        <div className="flex gap-1">
          <input
            type="text"
            value={newSnapshotName}
            onChange={e => setNewSnapshotName(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') handleCreate(); }}
            placeholder="Name des Snapshots"
            className="nodrag flex-1 min-w-0 border border-gray-300 rounded px-2 py-1 text-xs"
          />
          <button
            onClick={handleCreate}
            disabled={!newSnapshotName.trim()}
            className="nodrag px-2 bg-violet-500 hover:bg-violet-400 disabled:opacity-40 text-white font-semibold py-1 rounded text-xs transition-colors"
            title="Aktuelle Ventil-/Thermostat-Einstellungen aller Heizkörper als Snapshot speichern"
          >
            ↑
          </button>
        </div>
        {snapshots.length > 0 && (
          <p className="text-xs text-gray-400">{snapshots.length} Snapshot{snapshots.length !== 1 ? 's' : ''}</p>
        )}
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
