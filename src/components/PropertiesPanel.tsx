import type {
  HydraNode,
  PipeEdgeData,
  SourceData,
  PumpData,
  RadiatorData,
  PipeData,
} from '../types';

interface Props {
  selectedNode: HydraNode | null;
  selectedEdge: PipeEdgeData | null;
  onUpdateNode: (id: string, partial: Record<string, unknown>) => void;
  onUpdateEdge: (id: string, partial: Partial<PipeData>) => void;
}

// ── Shared form primitives ──────────────────────────────────────────────────

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <span className="block text-xs font-medium text-gray-500 mb-0.5">{label}</span>
      {children}
    </div>
  );
}

function NumInput({
  value, onChange, min, max, step = 0.1, unit,
}: {
  value: number; onChange: (v: number) => void;
  min?: number; max?: number; step?: number; unit?: string;
}) {
  return (
    <div className="flex items-center gap-1">
      <input
        type="number"
        value={value}
        min={min} max={max} step={step}
        onChange={e => { const v = parseFloat(e.target.value); if (!isNaN(v)) onChange(v); }}
        className="nodrag flex-1 min-w-0 border border-gray-300 rounded px-2 py-1 text-sm focus:outline-none focus:ring-1 focus:ring-blue-400"
      />
      {unit && <span className="text-xs text-gray-400 shrink-0">{unit}</span>}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mt-3">
      <h4 className="text-xs font-bold text-gray-500 uppercase tracking-wider mb-2 pb-1 border-b border-gray-100">
        {title}
      </h4>
      <div className="space-y-2">{children}</div>
    </div>
  );
}

// ── Node-type panels ────────────────────────────────────────────────────────

function SourcePanel({ data, onUpdate }: { data: SourceData; onUpdate: (p: Record<string, unknown>) => void }) {
  return (
    <Section title="Wärmequelle">
      <Field label="Vorlauftemperatur">
        <NumInput value={data.supplyTemp} onChange={v => onUpdate({ supplyTemp: v })} min={20} max={120} unit="°C" />
      </Field>
    </Section>
  );
}

function PumpPanel({ data, onUpdate }: { data: PumpData; onUpdate: (p: Record<string, unknown>) => void }) {
  return (
    <Section title="Pumpe">
      <Field label="Betriebsart">
        <select
          value={data.mode}
          onChange={e => onUpdate({ mode: e.target.value })}
          className="nodrag w-full border border-gray-300 rounded px-2 py-1 text-sm focus:outline-none focus:ring-1 focus:ring-blue-400"
        >
          <option value="constant-pressure">Konstanter Druck</option>
          <option value="constant-flow">Konstanter Volumenstrom</option>
        </select>
      </Field>
      {data.mode === 'constant-pressure' ? (
        <Field label="Förderdruck">
          <NumInput value={data.constantPressure} onChange={v => onUpdate({ constantPressure: v })} min={0} max={50000} step={100} unit="Pa" />
        </Field>
      ) : (
        <Field label="Volumenstrom">
          <NumInput value={data.constantFlow} onChange={v => onUpdate({ constantFlow: v })} min={0.01} max={10} step={0.05} unit="m³/h" />
        </Field>
      )}
    </Section>
  );
}

function RadiatorPanel({ data, onUpdate }: { data: RadiatorData; onUpdate: (p: Record<string, unknown>) => void }) {
  return (
    <>
      <Section title="Heizkörper">
        <Field label="Bezeichnung">
          <input
            type="text"
            value={data.label}
            onChange={e => onUpdate({ label: e.target.value })}
            className="nodrag w-full border border-gray-300 rounded px-2 py-1 text-sm focus:outline-none focus:ring-1 focus:ring-blue-400"
          />
        </Field>
        <Field label="Normleistung (75/65/20 °C)">
          <NumInput value={data.nominalPower} onChange={v => onUpdate({ nominalPower: v })} min={100} max={15000} step={50} unit="W" />
        </Field>
        <Field label="Ventil kVs">
          <NumInput value={data.kVs} onChange={v => onUpdate({ kVs: v })} min={0.01} max={5} step={0.01} unit="m³/h" />
        </Field>
      </Section>
      <Section title="Thermostatventil">
        <Field label="Zieltemperatur">
          <NumInput value={data.targetTemp} onChange={v => onUpdate({ targetTemp: v })} min={12} max={28} step={0.5} unit="°C" />
        </Field>
        <Field label="Proportionalbereich">
          <NumInput value={data.proportionalBand} onChange={v => onUpdate({ proportionalBand: v })} min={1} max={5} step={0.5} unit="K" />
        </Field>
      </Section>
      <Section title="Raummodell">
        <Field label="Starttemperatur">
          <NumInput value={data.roomStartTemp} onChange={v => onUpdate({ roomStartTemp: v })} min={-10} max={40} unit="°C" />
        </Field>
        <Field label="Wärmekapazität">
          <NumInput value={data.roomHeatCapacity} onChange={v => onUpdate({ roomHeatCapacity: v })} min={1} max={1000} step={5} unit="Wh/K" />
        </Field>
        <Field label="Wärmeabfluss">
          <NumInput value={data.roomHeatLoss} onChange={v => onUpdate({ roomHeatLoss: v })} min={1} max={1000} step={5} unit="W/K" />
        </Field>
      </Section>
    </>
  );
}

function PipePanel({ data, onUpdate }: { data: PipeData; onUpdate: (p: Partial<PipeData>) => void }) {
  return (
    <Section title="Rohr">
      <Field label="Innendurchmesser">
        <NumInput value={data.innerDiameter} onChange={v => onUpdate({ innerDiameter: v })} min={6} max={150} step={1} unit="mm" />
      </Field>
      <Field label="Länge (einfach)">
        <NumInput value={data.length} onChange={v => onUpdate({ length: v })} min={0.1} max={1000} step={0.5} unit="m" />
      </Field>
      <p className="text-xs text-gray-400 pt-1">Berechnung mit doppelter Länge (VL + RL)</p>
    </Section>
  );
}

// ── Main panel ──────────────────────────────────────────────────────────────

export function PropertiesPanel({ selectedNode, selectedEdge, onUpdateNode, onUpdateEdge }: Props) {
  const isEmpty = !selectedNode && !selectedEdge;

  return (
    <aside className="w-72 bg-white border-l border-gray-200 overflow-y-auto shrink-0">
      <div className="px-4 py-3 border-b border-gray-100 bg-gray-50">
        <h2 className="text-sm font-semibold text-gray-700">Eigenschaften</h2>
        {isEmpty && (
          <p className="text-xs text-gray-400 mt-0.5">Element auswählen zum Bearbeiten</p>
        )}
      </div>

      <div className="px-4 pb-4">
        {selectedNode?.type === 'source' && (
          <SourcePanel
            data={selectedNode.data as SourceData}
            onUpdate={p => onUpdateNode(selectedNode.id, p)}
          />
        )}
        {selectedNode?.type === 'pump' && (
          <PumpPanel
            data={selectedNode.data as PumpData}
            onUpdate={p => onUpdateNode(selectedNode.id, p)}
          />
        )}
        {selectedNode?.type === 'radiator' && (
          <RadiatorPanel
            data={selectedNode.data as RadiatorData}
            onUpdate={p => onUpdateNode(selectedNode.id, p)}
          />
        )}
        {selectedNode?.type === 'tee' && (
          <div className="mt-4 text-xs text-gray-400">T-Stück — keine einstellbaren Parameter.</div>
        )}
        {selectedEdge && (
          <PipePanel
            data={selectedEdge.data as PipeData}
            onUpdate={p => onUpdateEdge(selectedEdge.id, p)}
          />
        )}
      </div>
    </aside>
  );
}
