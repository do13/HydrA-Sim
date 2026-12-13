import { memo, startTransition, useDeferredValue, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Line, XAxis, YAxis, CartesianGrid, Tooltip, ReferenceLine, ReferenceDot, ResponsiveContainer,
  ComposedChart,
} from 'recharts';
import type {
  HydraNode,
  PipeEdgeData,
  SourceData,
  PumpData,
  RadiatorData,
  RadiatorCatalogSelection,
  FittingSetting,
  PipeData,
  BufferData,
  HeatGeneratorData,
  FlowBypassData,
  MixerData,
  RtbData,
  PumpCurvePoint,
  GlobalParams,
  TeeData,
  GeneratorSensor,
  LockoutPeriod,
  DefrostEvent,
} from '../types';
import { createDefrostEvent } from '../types';
import { groupRooms, roomNames, syncRoomFields } from '../engine/rooms';
import { emitterHeatRequirements } from '../engine/valveDesign';
import { useHydraulics } from '../context/HydraulicsContext';
import { useTimeline } from '../context/SimTimelineContext';
import { designHeatLoadW } from '../engine/thermodynamics';
import {
  radiatorValveKv, radiatorValveOpening, valveControlOf,
  DEFAULT_THERMOSTAT_HYSTERESIS_K, DEFAULT_ACTUATOR_RUN_TIME_S,
} from '../engine/hydraulics';
import { computeEmitterHeat } from '../engine/emitter';
import {
  isFloorHeating, floorParams, floorLoopLength, floorPartOf, FLOOR_DEFAULTS, FLOOR_SURFACE_MAX_TEMP,
  RETURN_FLOOR_DEFAULTS, RTB_DEFAULTS,
} from '../engine/floorHeating';
import {
  DEFAULT_DESIGN_DEVIATION_K, VALVE_INSERTS, getValveInsert,
  clampPreset, valveKvsAt, valvePresets, valveRegulatedFlowM3h, valveRequiredUpstreamPressurePa,
} from '../utils/valveInserts';
import {
  RADIATOR_MAKER_OPTIONS, DEFAULT_CATALOG_SELECTION, catalogRating, makerTypes, makerHeights,
} from '../utils/radiatorCatalog';
import {
  fittingsOfKind, getFitting, fittingKv, fittingMinSetting, fittingMaxSetting, type FittingKind,
} from '../utils/fittings';
import { ZETA_ADDABLES, addZetaTemplate } from '../utils/zetaValues';
import { MBAR, mbarToPa, paToMbar } from '../utils/units';
import { DEFAULT_MAX_POWER_STEP_PERCENT_PER_MIN } from '../engine/bufferStorage';
import { NumberInput } from './NumberInput';
import { normalizePumpCurve, pumpEnvelope, PUMP_CURVE_PRESETS } from '../engine/pumpCurve';

interface Props {
  selectedNode: HydraNode | null;
  selectedEdge: PipeEdgeData | null;
  onUpdateNode: (id: string, partial: Record<string, unknown>) => void;
  onUpdateEdge: (id: string, partial: Partial<PipeData>) => void;
  supplyTemp: number;
  outsideTemp: number;
  globalParams: GlobalParams;
  allNodes?: HydraNode[];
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

/**
 * Grenzen des Wärmeabflusses [W/K]. Sie begrenzen auch die Heizlast-Eingabe
 * (Heizlast = Wärmeabfluss × ΔT), damit beide Felder denselben Wertebereich
 * abbilden.
 */
const HEAT_LOSS_MIN = 1;
const HEAT_LOSS_MAX = 1000;

/**
 * Abgleich-Armatur (Rücklaufverschraubung bzw. Strangregulierventil):
 * Typ, Einstellung in Umdrehungen, kV-Wert und Druckverlust beim aktuellen
 * Volumenstrom.
 */
function FittingEditor({ kind, value, onChange, flowM3h, hint }: {
  kind: FittingKind;
  value: FittingSetting | undefined;
  onChange: (v: FittingSetting | undefined) => void;
  flowM3h?: number;
  hint?: string;
}) {
  const options = fittingsOfKind(kind);
  const f = getFitting(value?.type);
  const setting = f ? Math.min(fittingMaxSetting(f), Math.max(fittingMinSetting(f), value?.setting ?? fittingMaxSetting(f))) : 0;
  const kv = f ? fittingKv(f, setting) : undefined;
  const dpMbar = kv !== undefined && flowM3h !== undefined ? 1000 * (flowM3h / kv) ** 2 : undefined;
  return (
    <>
      <Field label="Typ">
        <select
          className="nodrag w-full border border-gray-300 rounded px-2 py-1 text-sm bg-white"
          value={f?.id ?? ''}
          onChange={e => {
            const nf = getFitting(e.target.value);
            onChange(nf ? { type: nf.id, setting: fittingMaxSetting(nf) } : undefined);
          }}
        >
          <option value="">{kind === 'lockshield' ? 'keine / nicht berücksichtigt' : 'kein Strangregulierventil'}</option>
          {options.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
      </Field>
      {f && (
        <>
          <Field label="Einstellung">
            <NumInput
              value={setting}
              onChange={v => onChange({ type: f.id, setting: v })}
              min={fittingMinSetting(f)} max={fittingMaxSetting(f)} step={f.step} unit="U"
            />
          </Field>
          <p className="text-xs text-gray-600">
            kV = {kv!.toFixed(3).replace('.', ',')} m³/h
            {dpMbar !== undefined && <> · Δp = {dpMbar.toFixed(1).replace('.', ',')} mbar bei {flowM3h!.toFixed(3).replace('.', ',')} m³/h</>}
          </p>
          <p className="text-xs text-gray-400">{f.description}. Quelle: {f.source}</p>
          {hint && <p className="text-xs text-gray-400">{hint}</p>}
        </>
      )}
    </>
  );
}

/** Heizkörperleistung: direkt eingeben oder nach Bauart aus einer Herstellertabelle. */
function RadiatorRatingEditor({ data, onUpdate }: { data: RadiatorData; onUpdate: (d: Partial<RadiatorData>) => void }) {
  const sel = data.catalog;
  const select = 'nodrag w-full border border-gray-300 rounded px-2 py-1 text-sm bg-white';
  const apply = (next: Partial<RadiatorCatalogSelection>) => {
    const r = catalogRating({ ...(sel ?? DEFAULT_CATALOG_SELECTION), ...next });
    onUpdate({ catalog: r.selection, nominalPower: r.nominalPower, exponent: r.exponent });
  };
  const rating = sel ? catalogRating(sel) : undefined;
  return (
    <>
      <Field label="Leistungsangabe">
        <select
          className={select}
          value={sel ? 'catalog' : 'direct'}
          onChange={e => (e.target.value === 'catalog' ? apply({}) : onUpdate({ catalog: undefined }))}
        >
          <option value="direct">Leistung direkt eingeben</option>
          <option value="catalog">nach Bauart (Herstellertabelle)</option>
        </select>
      </Field>
      {rating && sel ? (
        <>
          <Field label="Hersteller">
            <select className={select} value={rating.selection.maker} onChange={e => apply({ maker: e.target.value })}>
              {RADIATOR_MAKER_OPTIONS.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          </Field>
          <Field label="Typ">
            <select className={select} value={rating.selection.type} onChange={e => apply({ type: e.target.value })}>
              {makerTypes(rating.maker).map(t => <option key={t} value={t}>Typ {t}</option>)}
            </select>
          </Field>
          <Field label="Bauhöhe">
            <select className={select} value={rating.selection.heightMm} onChange={e => apply({ heightMm: Number(e.target.value) })}>
              {makerHeights(rating.maker, rating.selection.type).map(h => <option key={h} value={h}>{h} mm</option>)}
            </select>
          </Field>
          <Field label="Baulänge">
            <NumInput value={rating.selection.lengthMm} onChange={v => apply({ lengthMm: v })} min={200} max={6000} step={100} unit="mm" />
          </Field>
          <p className="text-xs text-gray-600">
            Normleistung (75/65/20 °C): <b>{rating.nominalPower} W</b> ({rating.wPerM} W/m) · n = {rating.exponent.toFixed(4).replace('.', ',')}
          </p>
          <p className="text-xs text-gray-400">Quelle: {rating.maker.source}</p>
        </>
      ) : (
        <>
          <Field label="Bauart / Maße">
            <TextInput value={data.designation ?? ''} onChange={v => onUpdate({ designation: v || undefined })} placeholder="z. B. Typ 22, 600 × 1200 mm" />
          </Field>
          <Field label="Normleistung (75/65/20 °C)">
            <NumInput value={data.nominalPower} onChange={v => onUpdate({ nominalPower: v })} min={100} max={15000} step={50} unit="W" />
          </Field>
          <Field label="Exponent n (EN 442)">
            <NumInput value={data.exponent ?? 1.3} onChange={v => onUpdate({ exponent: v })} min={1.0} max={2.0} step={0.05} />
          </Field>
        </>
      )}
    </>
  );
}

function NumInput({
  value, onChange, min, max, step = 0.1, unit, disabled,
}: {
  value: number; onChange: (v: number) => void;
  min?: number; max?: number; step?: number; unit?: string; disabled?: boolean;
}) {
  return (
    <div className="flex items-center gap-1">
      <NumberInput
        value={value} onChange={onChange} min={min} max={max} step={step} disabled={disabled}
        className="nodrag flex-1 min-w-0 border border-gray-300 rounded px-2 py-1 text-sm focus:outline-none focus:ring-1 focus:ring-blue-400 disabled:bg-gray-100 disabled:text-gray-400"
      />
      {unit && <span className="text-xs text-gray-400 shrink-0">{unit}</span>}
    </div>
  );
}

function TextInput({
  value, onChange, placeholder,
}: {
  value: string; onChange: (v: string) => void; placeholder?: string;
}) {
  return (
    <input
      type="text"
      value={value}
      onChange={e => onChange(e.target.value)}
      placeholder={placeholder}
      className="nodrag w-full border border-gray-300 rounded px-2 py-1 text-sm focus:outline-none focus:ring-1 focus:ring-blue-400"
    />
  );
}

function TextareaInput({
  value, onChange, placeholder,
}: {
  value: string; onChange: (v: string) => void; placeholder?: string;
}) {
  return (
    <textarea
      value={value}
      onChange={e => onChange(e.target.value)}
      placeholder={placeholder}
      className="nodrag w-full border border-gray-300 rounded px-2 py-1 text-sm focus:outline-none focus:ring-1 focus:ring-blue-400 resize-none"
      rows={3}
    />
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
    <>
      <Section title="Bezeichnung & Beschreibung">
        <Field label="Bezeichnung">
          <TextInput value={data.label} onChange={v => onUpdate({ label: v })} />
        </Field>
        <Field label="Beschreibung">
          <TextareaInput 
            value={data.description || ''} 
            onChange={v => onUpdate({ description: v || undefined })} 
            placeholder="Optional: Beschreibung dieser Wärmequelle"
          />
        </Field>
      </Section>
      <Section title="Wärmequelle">
        <Field label="Vorlauftemperatur">
          <NumInput value={data.supplyTemp} onChange={v => onUpdate({ supplyTemp: v })} min={20} max={120} unit="°C" />
        </Field>
      </Section>
    </>
  );
}

function PumpPanel({ data, onUpdate }: { data: PumpData; onUpdate: (p: Record<string, unknown>) => void }) {
  const hasTable = !!normalizePumpCurve(data.curvePoints);
  const showCurveParams = data.mode === 'efficiency-curve'
    || data.mode === 'proportional-pressure'
    || data.applyCurveLimit
    || hasTable;
  const hyd = useHydraulics();
  const operating = hyd && !hyd.error ? { flowM3h: hyd.totalFlowM3h, pressurePa: hyd.pumpPressurePa } : undefined;
  return (
    <>
      <Section title="Bezeichnung & Beschreibung">
        <Field label="Bezeichnung">
          <TextInput value={data.label} onChange={v => onUpdate({ label: v })} />
        </Field>
        <Field label="Beschreibung">
          <TextareaInput
            value={data.description || ''}
            onChange={v => onUpdate({ description: v || undefined })}
            placeholder="Optional: Beschreibung dieser Pumpe"
          />
        </Field>
      </Section>
      <Section title="Pumpe">
        <Field label="Betriebsart">
          <select value={data.mode} onChange={e => onUpdate({ mode: e.target.value })}
            className="nodrag w-full border border-gray-300 rounded px-2 py-1 text-sm">
            <option value="constant-pressure">Konstantdruck</option>
            <option value="proportional-pressure">Proportionaldruck</option>
            <option value="constant-flow">Konstanter Volumenstrom</option>
            <option value="efficiency-curve">Pumpenkennlinie (direkt)</option>
          </select>
        </Field>
        {data.mode === 'constant-pressure' && (
          <Field label="Förderdruck">
            <NumInput value={paToMbar(data.constantPressure)} onChange={v => onUpdate({ constantPressure: mbarToPa(v) })}
              min={0} max={2000} step={5} unit={MBAR} />
          </Field>
        )}
        {(data.mode === 'constant-flow' || data.mode === 'proportional-pressure') && (
          <Field label={data.mode === 'proportional-pressure' ? 'Auslegungsvolumenstrom' : 'Volumenstrom'}>
            <NumInput value={data.constantFlow} onChange={v => onUpdate({ constantFlow: v })} min={0.01} max={10} step={0.05} unit="m³/h" />
          </Field>
        )}
        {/* Pump curve parameters – used directly in efficiency-curve mode, as envelope otherwise */}
        <PumpCurveEditor points={data.curvePoints} onChange={p => onUpdate({ curvePoints: p })} />
        {!hasTable && (
          <>
            <Field label="Pumpenkurve – Max. Förderhöhe">
              <NumInput value={data.maxHead ?? 6} onChange={v => onUpdate({ maxHead: v })} min={0.5} max={50} step={0.5} unit="m" />
            </Field>
            <Field label="Pumpenkurve – Max. Leistung">
              <NumInput value={data.maxPower ?? 40} onChange={v => onUpdate({ maxPower: v })} min={1} max={5000} step={10} unit="W" />
            </Field>
          </>
        )}
        {data.mode !== 'efficiency-curve' && (
          <label className="flex items-center gap-2 text-xs text-gray-600 cursor-pointer">
            <input type="checkbox" checked={!!data.applyCurveLimit}
              onChange={e => onUpdate({ applyCurveLimit: e.target.checked })} />
            Pumpenkurve als Envelope (begrenzt Betriebsart)
          </label>
        )}
        {showCurveParams && (
          <PumpCurveDiagram maxHead={data.maxHead ?? 6} maxPower={data.maxPower ?? 40} curvePoints={data.curvePoints} operating={operating} />
        )}
      </Section>
    </>
  );
}

/**
 * Simple pump characteristic curve diagram.
 * Shows the operating range: head vs. flow, with power limit constraint.
 */
/**
 * Pumpenkennlinie.
 *
 * `memo`, damit das Diagramm nicht bei jedem App-Render (Auswahl, Ziehen,
 * Zeitleisten-Schieben) neu gezeichnet wird – nur wenn sich die Kennwerte
 * ändern. Recharts-Animationen sind abgeschaltet (siehe unten).
 */
const PumpCurveDiagram = memo(function PumpCurveDiagram({ maxHead, maxPower, curvePoints, operating }: {
  maxHead: number;
  maxPower: number;
  curvePoints?: PumpCurvePoint[];
  /** Betriebspunkt aus dem Abgleich (falls vorhanden). */
  operating?: { flowM3h: number; pressurePa: number };
}) {
  const table = normalizePumpCurve(curvePoints);
  const env = pumpEnvelope(maxHead, maxPower, table);
  if (!env) return null;
  const maxQ = Math.max(env.zeroFlowM3h * 1.05, operating ? operating.flowM3h * 1.1 : 0, 0.1);
  const N = 40;
  const points: { flowM3h: number; headM?: number; dataM?: number }[] = [];
  for (let i = 0; i <= N; i++) {
    const q = (maxQ * i) / N;
    points.push({ flowM3h: parseFloat(q.toFixed(3)), headM: parseFloat((env.headPa(q) / 10000).toFixed(3)) });
  }
  // Wertepaare als Punkte (an ihrer exakten Stelle einsortiert)
  for (const p of table ?? []) {
    points.push({ flowM3h: p.flowM3h, headM: p.headPa / 10000, dataM: p.headPa / 10000 });
  }
  points.sort((x, y) => x.flowM3h - y.flowM3h);
  const Q_rated_m3h = maxPower / (maxHead * 10000) * 3600;

  return (
    <div className="mt-3 p-2 bg-gray-50 rounded border border-gray-200">
      <div className="text-xs font-semibold text-gray-600 mb-2">
        Pumpenkennlinie {table ? '(Wertepaare)' : '(Näherung)'}
      </div>
      <ResponsiveContainer width="100%" height={150}>
        <ComposedChart data={points} margin={{ top: 5, right: 20, left: 0, bottom: 30 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#e0e0e0" />
          <XAxis
            dataKey="flowM3h" type="number" domain={[0, maxQ]}
            tickFormatter={(v: number) => v.toFixed(1)}
            label={{ value: 'Volumenstrom (m³/h)', offset: 0, position: 'bottom', fontSize: 11 }}
            tick={{ fontSize: 10 }}
          />
          <YAxis
            label={{ value: 'Förderhöhe (m)', angle: -90, position: 'insideLeft', fontSize: 11 }}
            tick={{ fontSize: 10 }}
          />
          <Tooltip
            formatter={(value: unknown) => (typeof value === 'number' ? value.toFixed(2) : '')}
            labelFormatter={(q: unknown) => (typeof q === 'number' ? `${q.toFixed(2)} m³/h` : '')}
            contentStyle={{ fontSize: 11, backgroundColor: '#fff9e6', border: '1px solid #ffd700' }}
          />
          <Line
            type="linear" dataKey="headM" stroke="#f59e0b" dot={false} strokeWidth={2}
            name="Förderhöhe" isAnimationActive={false} connectNulls
          />
          {table && (
            <Line
              type="linear" dataKey="dataM" stroke="none" dot={{ r: 3, fill: '#b45309' }}
              name="Wertepaar" isAnimationActive={false} legendType="none"
            />
          )}
          {!table && (
            <ReferenceLine
              x={Q_rated_m3h}
              stroke="#9ca3af"
              strokeDasharray="4 4"
              label={{ value: `Q_rated ${Q_rated_m3h.toFixed(2)} m³/h`, position: 'top', fontSize: 9, fill: '#666' }}
            />
          )}
          {operating && operating.flowM3h > 0 && (
            <ReferenceDot
              x={operating.flowM3h} y={operating.pressurePa / 10000} r={5}
              fill="#4f46e5" stroke="#fff"
            />
          )}
        </ComposedChart>
      </ResponsiveContainer>
      <div className="text-xs text-gray-600 mt-2 space-y-0.5">
        <div>Förderhöhe bei Q=0: <span className="font-semibold">{(env.maxHeadPa / 10000).toFixed(2)} m</span>
          {' '}· Kurvenende ≈ <span className="font-semibold">{env.zeroFlowM3h.toFixed(2)} m³/h</span></div>
        {!table && (
          <div>Max. Leistung: <span className="font-semibold">{maxPower} W</span> · Bemessungspunkt {Q_rated_m3h.toFixed(2)} m³/h</div>
        )}
        {operating && operating.flowM3h > 0 && (
          <div className="text-indigo-700">
            ● Betriebspunkt {operating.flowM3h.toFixed(3)} m³/h ({(operating.flowM3h / 0.06).toFixed(1)} l/min)
            {' '}bei {(operating.pressurePa / 1000).toFixed(1)} kPa
          </div>
        )}
      </div>
    </div>
  );
});

type CurveUnits = 'm3h-m' | 'lmin-kpa';
const CURVE_UNITS: Record<CurveUnits, { flow: string; head: string; toFlow: (v: number) => number; fromFlow: (q: number) => number; toHead: (v: number) => number; fromHead: (pa: number) => number }> = {
  'm3h-m':    { flow: 'm³/h',  head: 'm',   toFlow: v => v,        fromFlow: q => q,        toHead: v => v * 10000, fromHead: pa => pa / 10000 },
  'lmin-kpa': { flow: 'l/min', head: 'kPa', toFlow: v => v * 0.06, fromFlow: q => q / 0.06, toHead: v => v * 1000,  fromHead: pa => pa / 1000 },
};

/**
 * Eingabe einer Herstellerkennlinie als Wertepaare (Volumenstrom, Förderhöhe).
 * Ohne Wertepaare gilt die Näherung aus max. Förderhöhe und Leistung.
 */
function PumpCurveEditor({ points, onChange }: {
  points: PumpCurvePoint[] | undefined;
  onChange: (p: PumpCurvePoint[] | undefined) => void;
}) {
  const [units, setUnits] = useState<CurveUnits>('lmin-kpa');
  const u = CURVE_UNITS[units];
  const active = !!points;
  const valid = !!normalizePumpCurve(points);
  const fmt = (v: number) => Math.round(v * 1000) / 1000;
  const setPoint = (i: number, patch: Partial<PumpCurvePoint>) =>
    onChange(points!.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  return (
    <div className="space-y-2">
      <Field label="Kennlinie">
        <select
          className="nodrag w-full border border-gray-300 rounded px-2 py-1 text-sm bg-white"
          value={active ? 'table' : 'approx'}
          onChange={e => onChange(e.target.value === 'table'
            ? (points ?? [{ flowM3h: 0, headPa: 60000 }, { flowM3h: 1, headPa: 40000 }, { flowM3h: 2, headPa: 0 }])
            : undefined)}
        >
          <option value="approx">Näherung aus max. Förderhöhe und Leistung</option>
          <option value="table">Herstellerkennlinie (Wertepaare)</option>
        </select>
      </Field>
      {active && (
        <>
          <div className="flex gap-2 items-center">
            <select
              className="nodrag flex-1 min-w-0 w-0 border border-gray-300 rounded px-2 py-1 text-xs bg-white"
              value=""
              onChange={e => {
                const preset = PUMP_CURVE_PRESETS.find(p => p.id === e.target.value);
                if (preset) onChange(preset.points.map(p => ({ ...p })));
              }}
            >
              <option value="">Vorlage laden …</option>
              {PUMP_CURVE_PRESETS.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
            <select
              className="nodrag shrink-0 border border-gray-300 rounded px-1 py-1 text-xs bg-white"
              value={units}
              onChange={e => setUnits(e.target.value as CurveUnits)}
              title="Einheiten der Eingabe"
            >
              <option value="lmin-kpa">l/min · kPa</option>
              <option value="m3h-m">m³/h · m</option>
            </select>
          </div>
          <table className="w-full text-xs">
            <thead>
              <tr className="text-gray-500">
                <th className="text-left font-normal">Volumenstrom [{u.flow}]</th>
                <th className="text-left font-normal">Förderhöhe [{u.head}]</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {points!.map((p, i) => (
                <tr key={i}>
                  <td className="pr-1 py-0.5">
                    <NumberInput
                      className="nodrag w-full border border-gray-300 rounded px-1 py-0.5 text-xs tabular-nums"
                      value={fmt(u.fromFlow(p.flowM3h))}
                      onChange={v => setPoint(i, { flowM3h: u.toFlow(v) })}
                      min={0} step={units === 'lmin-kpa' ? 1 : 0.05}
                    />
                  </td>
                  <td className="pr-1 py-0.5">
                    <NumberInput
                      className="nodrag w-full border border-gray-300 rounded px-1 py-0.5 text-xs tabular-nums"
                      value={fmt(u.fromHead(p.headPa))}
                      onChange={v => setPoint(i, { headPa: u.toHead(v) })}
                      min={0} step={units === 'lmin-kpa' ? 1 : 0.1}
                    />
                  </td>
                  <td className="text-right">
                    <button
                      className="text-gray-400 hover:text-red-600 px-1 disabled:opacity-30"
                      disabled={points!.length <= 2}
                      title="Punkt entfernen"
                      onClick={() => onChange(points!.filter((_, j) => j !== i))}
                    >✕</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="flex justify-between items-center">
            <button
              className="text-xs text-blue-600 hover:underline disabled:opacity-40"
              disabled={points!.length >= 12}
              onClick={() => {
                const last = points![points!.length - 1];
                onChange([...points!, { flowM3h: last.flowM3h + (units === 'lmin-kpa' ? 0.3 : 0.5), headPa: Math.max(0, last.headPa * 0.5) }]);
              }}
            >+ Punkt</button>
            <span className="text-[10px] text-gray-400">2 – 12 Punkte, linear interpoliert</span>
          </div>
          {!valid && <p className="text-xs text-red-600">Mindestens zwei gültige Punkte nötig – bis dahin gilt die Näherung.</p>}
          <p className="text-[10px] text-gray-400">
            Vor dem ersten Punkt gilt dessen Förderhöhe; hinter dem letzten wird das letzte
            Segment bis 0 verlängert. Steigende Werte werden auf den Vorgänger begrenzt.
          </p>
          {PUMP_CURVE_PRESETS.filter(p => JSON.stringify(p.points) === JSON.stringify(points)).map(p => (
            <p key={p.id} className="text-[10px] text-gray-500">Quelle: {p.source}</p>
          ))}
        </>
      )}
    </div>
  );
}

/**
 * Montiert ein teures Diagramm erst **nach** dem ersten Paint und mit niedriger
 * Priorität (`startTransition`). Wird das Panel für einen anderen Knoten neu
 * aufgebaut (z. B. Rohr → Heizkörper), läuft der erste Chart-Render sonst im
 * dringenden Renderdurchlauf und verzögert genau die sichtbare Knotenauswahl.
 * Der Platzhalter hält die Höhe stabil, damit das Panel nicht springt.
 */
function DeferredChartMount({ height, children }: { height: number; children: ReactNode }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => startTransition(() => setReady(true)));
    return () => cancelAnimationFrame(id);
  }, []);
  return ready ? <>{children}</> : <div style={{ height }} aria-hidden />;
}

/** Ein Punkt der EN-442-Kennlinie (Q und T_RL über dem Volumenstrom). */
interface CurvePoint {
  flow: number;
  Q: number;
  T_RL: number;
}

/**
 * EN-442-Kennlinie eines Heizkörpers.
 *
 * Bewusst `memo`: dieser Plot ist der teuerste Teil des Panels. Er soll nur neu
 * gezeichnet werden, wenn sich die Kurvenparameter wirklich ändern – nicht bei
 * jeder Auswahl-/Ziehbewegung im Netzwerk.
 *
 * Recharts würde die Linien standardmäßig über ~1,5 s animieren und dabei
 * fortlaufend neu rendern. Das belegte den Main Thread genau in dem Moment, in
 * dem der Anwender den nächsten Knoten anklickt – die Auswahl wirkte dadurch
 * "verloren". Deshalb `isAnimationActive={false}`.
 */const RadiatorCurveChart = memo(function RadiatorCurveChart({
  curveData, qReq, flow, qCurrent, trlCurrent,
}: {
  curveData: CurvePoint[];
  qReq: number;
  flow: number | undefined;
  qCurrent: number | undefined;
  trlCurrent: number | undefined;
}) {
  return (
    <ResponsiveContainer width="100%" height={140}>
      <ComposedChart data={curveData} margin={{ top: 4, right: 40, left: -20, bottom: 4 }}>
        <CartesianGrid strokeDasharray="2 2" stroke="#e5e7eb" />
        <XAxis 
          dataKey="flow" 
          tick={{ fontSize: 10, fill: '#6b7280' }} 
          axisLine={{ stroke: '#d1d5db' }}
          label={{ value: 'Volumenstrom (m³/h)', position: 'insideBottom', offset: -2, fontSize: 9 }} 
        />
        <YAxis 
          yAxisId="left" 
          tick={{ fontSize: 10, fill: '#6366f1' }} 
          axisLine={{ stroke: '#6366f1' }}
          label={{ value: 'Q (W)', angle: -90, position: 'insideLeft', fontSize: 9, fill: '#6366f1' }} 
        />
        <YAxis 
          yAxisId="right" 
          orientation="right" 
          tick={{ fontSize: 10, fill: '#f97316' }} 
          axisLine={{ stroke: '#f97316' }}
          label={{ value: 'T_RL (°C)', angle: 90, position: 'insideRight', fontSize: 9, fill: '#f97316' }} 
        />
        <Tooltip
          formatter={(v, name) => {
            if (name === 'Q') return [`${v ?? 0} W`, 'Wärmeleistung'];
            if (name === 'T_RL') return [`${v ?? 0} °C`, 'Rücklauf'];
            return [v, name];
          }}
          labelFormatter={v => `Flow: ${v} m³/h`}
          contentStyle={{ fontSize: 11 }}
        />
        <Line yAxisId="left" type="monotone" dataKey="Q" stroke="#6366f1" strokeWidth={2} dot={false} isAnimationActive={false} />
        <Line yAxisId="right" type="monotone" dataKey="T_RL" stroke="#f97316" strokeWidth={2} dot={false} isAnimationActive={false} />
        {qReq > 0 && (
          <ReferenceLine yAxisId="left" y={qReq} stroke="#f59e0b" strokeDasharray="4 2"
            label={{ value: `Q_req ${qReq.toFixed(0)} W`, position: 'insideTopRight', fontSize: 9, fill: '#f59e0b' }} />
        )}
        {flow !== undefined && (
          <ReferenceLine x={flow} stroke="#6b7280" strokeDasharray="4 4" strokeWidth={2}
            label={{ value: `${flow.toFixed(3)} m³/h`, position: 'top', fontSize: 10, fill: '#1f2937', fontWeight: 'bold' }} />
        )}
        {qCurrent !== undefined && (
          <ReferenceLine yAxisId="left" y={Math.round(qCurrent)} stroke="#6366f1" strokeDasharray="4 2" strokeWidth={1.5}
            label={{ value: `${qCurrent.toFixed(0)} W`, position: 'insideBottomRight', fontSize: 9, fill: '#6366f1' }} />
        )}
        {trlCurrent !== undefined && (
          <ReferenceLine yAxisId="right" y={Math.round(trlCurrent * 10) / 10} stroke="#f97316" strokeDasharray="4 2" strokeWidth={1.5}
            label={{ value: `${trlCurrent.toFixed(1)} °C`, position: 'insideRight', fontSize: 9, fill: '#f97316' }} />
        )}
      </ComposedChart>
    </ResponsiveContainer>
  );
});

/** Ein Punkt der Ventileinsatz-Kennlinie (kV über der Regelabweichung). */
interface ValveCurvePoint {
  dev: number;
  kv: number;
}

/**
 * kV-Kennlinie des Ventileinsatzes über der Regelabweichung (T_Soll − T_Raum).
 *
 * Wie `RadiatorCurveChart` bewusst `memo` + `isAnimationActive={false}`: teure
 * Recharts-Renders gehören nicht in den dringenden Renderdurchlauf eines
 * Klick-Handlers.
 */
const ValveCurveChart = memo(function ValveCurveChart({
  curveData, designDeviation, operatingDeviation,
}: {
  curveData: ValveCurvePoint[];
  designDeviation: number;
  operatingDeviation: number;
}) {
  const showOperating = operatingDeviation > 0 && operatingDeviation <= 4;
  return (
    <ResponsiveContainer width="100%" height={120}>
      <ComposedChart data={curveData} margin={{ top: 6, right: 10, left: -24, bottom: 4 }}>
        <CartesianGrid strokeDasharray="2 2" stroke="#e5e7eb" />
        <XAxis
          dataKey="dev"
          type="number"
          domain={[0, 4]}
          ticks={[0, 1, 2, 3, 4]}
          tick={{ fontSize: 10, fill: '#6b7280' }}
          axisLine={{ stroke: '#d1d5db' }}
          label={{ value: 'Regelabweichung (K)', position: 'insideBottom', offset: -2, fontSize: 9 }}
        />
        <YAxis
          tick={{ fontSize: 10, fill: '#0d9488' }}
          axisLine={{ stroke: '#0d9488' }}
          label={{ value: 'kV (m³/h)', angle: -90, position: 'insideLeft', fontSize: 9, fill: '#0d9488' }}
        />
        <Tooltip
          formatter={v => [`${Number(v ?? 0).toFixed(3)} m³/h`, 'kV']}
          labelFormatter={v => `Regelabweichung ${v} K`}
          contentStyle={{ fontSize: 11 }}
        />
        <Line type="monotone" dataKey="kv" stroke="#0d9488" strokeWidth={2} dot={false} isAnimationActive={false} />
        <ReferenceLine
          x={designDeviation}
          stroke="#f59e0b"
          strokeDasharray="4 2"
          label={{ value: `Auslegung ${designDeviation} K`, position: 'insideTopLeft', fontSize: 9, fill: '#b45309' }}
        />
        {showOperating && (
          <ReferenceLine
            x={operatingDeviation}
            stroke="#6b7280"
            strokeDasharray="4 4"
            label={{ value: `ΔT ${operatingDeviation.toFixed(1)} K`, position: 'insideBottomRight', fontSize: 9, fill: '#374151' }}
          />
        )}
      </ComposedChart>
    </ResponsiveContainer>
  );
});

/**
 * Eingabefelder einer Fußbodenheizfläche (eigenständige FBH oder
 * Rücklauf-Fußbodenheizung eines Heizkörpers). `fd` ist die Fläche als
 * Heizfläche gesehen (siehe `floorPartOf`), `onChange` schreibt die Felder.
 */
function FloorFieldsEditor({ fd, onChange, simRad, opPoint }: {
  fd: RadiatorData;
  onChange: (p: Record<string, unknown>) => void;
  simRad?: { surfaceTemp?: number; screedTemp?: number };
  opPoint?: { surfaceTemp?: number; screedTemp?: number };
}) {
  const floor = floorParams(fd);
  return (
    <>
      <Field label="Bauart">
        <select
          className="nodrag w-full border border-gray-300 rounded px-2 py-1 text-sm bg-white"
          value={fd.floorSystem ?? 'wet'}
          onChange={e => onChange(e.target.value === 'milled'
            ? { floorSystem: 'milled', pipeCoverMm: fd.pipeCoverMm ?? FLOOR_DEFAULTS.pipeCoverMm }
            : { floorSystem: undefined })}
        >
          <option value="wet">Nassestrich (Rohr im Estrich, ~45 mm Überdeckung)</option>
          <option value="milled">Fräsystem (nachträglich eingefräst)</option>
        </select>
      </Field>
      {floor.system === 'milled' && (
        <>
          <Field label="Überdeckung über Rohroberkante">
            <NumInput value={fd.pipeCoverMm ?? FLOOR_DEFAULTS.pipeCoverMm} onChange={v => onChange({ pipeCoverMm: v })} min={0} max={30} step={0.5} unit="mm" />
          </Field>
          <p className="text-xs text-gray-400 -mt-1">
            Verguss über dem Rohr (Frästiefe − Rohr-Außendurchmesser) plus Ausgleichsmasse.
            Fliesen samt Kleber gehören zum Bodenbelag.
          </p>
        </>
      )}
      <Field label="Beheizte Fläche">
        <NumInput value={fd.floorArea ?? FLOOR_DEFAULTS.floorArea} onChange={v => onChange({ floorArea: v })} min={1} max={200} step={0.5} unit="m²" />
      </Field>
      <Field label="Verlegeabstand">
        <select
          className="nodrag w-full border border-gray-300 rounded px-2 py-1 text-sm bg-white"
          value={fd.pipeSpacingCm ?? FLOOR_DEFAULTS.pipeSpacingCm}
          onChange={e => onChange({ pipeSpacingCm: Number(e.target.value) })}
        >
          {[5, 7.5, 10, 12.5, 15, 20, 25, 30].map(v => <option key={v} value={v}>VA {String(v).replace(".", ",")} cm</option>)}
        </select>
      </Field>
      <Field label="Bodenbelag R_λB">
        <select
          className="nodrag w-full border border-gray-300 rounded px-2 py-1 text-sm bg-white"
          value={fd.floorCoveringR ?? FLOOR_DEFAULTS.floorCoveringR}
          onChange={e => onChange({ floorCoveringR: Number(e.target.value) })}
        >
          <option value={0}>0,00 – ohne Belag</option>
          <option value={0.01}>0,01 – Fliesen / Stein</option>
          <option value={0.05}>0,05 – Parkett dünn / Vinyl</option>
          <option value={0.1}>0,10 – Parkett / Teppich</option>
          <option value={0.15}>0,15 – dicker Teppich (Grenzwert EN 1264)</option>
        </select>
      </Field>
      <Field label={floor.system === 'milled' ? 'Dicke Bestandsestrich' : 'Estrichdicke'}>
        <NumInput value={fd.screedThicknessCm ?? FLOOR_DEFAULTS.screedThicknessCm} onChange={v => onChange({ screedThicknessCm: v })} min={2} max={15} step={0.5} unit="cm" />
      </Field>
      <Field label="Rohrlänge Heizkreis (VL + RL)">
        <NumInput value={Math.round(floorLoopLength(fd) * 10) / 10} onChange={v => onChange({ loopLengthM: v })} min={5} max={200} step={1} unit="m" />
      </Field>
      {fd.loopLengthM ? (
        <button className="text-xs text-blue-600 hover:underline" onClick={() => onChange({ loopLengthM: undefined })}>
          ↺ aus Fläche und Verlegeabstand ableiten
        </button>
      ) : null}
      <Field label="Rohr-Innendurchmesser">
        <NumInput value={fd.loopInnerDiameterMm ?? FLOOR_DEFAULTS.loopInnerDiameterMm} onChange={v => onChange({ loopInnerDiameterMm: v })} min={8} max={20} step={0.5} unit="mm" />
      </Field>
      <Field label="Starttemperatur Estrich">
        <NumInput value={fd.screedStartTemp ?? fd.roomStartTemp} onChange={v => onChange({ screedStartTemp: v })} min={-10} max={50} unit="°C" />
      </Field>
      <div className="text-xs text-gray-600 space-y-0.5">
        <div>
          K_H <span className="tabular-nums font-medium">{floor.kH.toFixed(2)}</span> W/(m²K)
          {' '}· Speicher <span className="tabular-nums">{(floor.screedCapWh / 1000).toFixed(2)}</span> kWh/K
        </div>
        <div className="text-gray-400">
          {floor.system === 'milled'
            ? <>Rohr dicht unter der Oberfläche; Estrich als Speicher angekoppelt (≈ {(floor.screedCapWh / floor.gScreed).toFixed(1)} h)</>
            : <>Zeitkonstante Estrich → Raum ≈ {(floor.screedCapWh / floor.gRoom).toFixed(1)} h</>}
        </div>
        {(simRad?.surfaceTemp ?? opPoint?.surfaceTemp) !== undefined && (
          <div className={(simRad?.surfaceTemp ?? opPoint!.surfaceTemp!) > FLOOR_SURFACE_MAX_TEMP ? 'text-red-600' : ''}>
            Oberfläche {(simRad?.surfaceTemp ?? opPoint!.surfaceTemp!).toFixed(1)} °C
            {(simRad?.surfaceTemp ?? opPoint!.surfaceTemp!) > FLOOR_SURFACE_MAX_TEMP
              ? ` – über ${FLOOR_SURFACE_MAX_TEMP} °C (Grenzwert Aufenthaltszone)`
              : ''}
            {(simRad?.screedTemp ?? opPoint?.screedTemp) !== undefined && (
              <> · Estrich {(simRad?.screedTemp ?? opPoint!.screedTemp!).toFixed(1)} °C</>
            )}
          </div>
        )}
      </div>
    </>
  );
}

/**
 * Rücklauf-Fußbodenheizung im selben Raum: das Rücklaufwasser des Heizkörpers
 * durchströmt danach die Fläche (optional mit Rücklauftemperaturbegrenzer).
 */
function ReturnFloorEditor({ data, onUpdate, simRad, opPoint }: {
  data: RadiatorData;
  onUpdate: (p: Record<string, unknown>) => void;
  simRad?: { surfaceTemp?: number; screedTemp?: number; radiatorReturnTemp?: number; rtbPos?: number };
  opPoint?: { surfaceTemp?: number; screedTemp?: number; radiatorReturnTemp?: number; rtbPos?: number };
}) {
  const rf = data.returnFloor;
  const fd = floorPartOf(data);
  const rtb = rf?.rtb;
  const setRf = (p: Record<string, unknown>) => onUpdate({ returnFloor: { ...rf, ...p } });
  const setRtb = (p: Partial<RtbData>) => setRf({ rtb: { ...RTB_DEFAULTS, ...rtb, ...p } });
  const T_rad = simRad?.radiatorReturnTemp ?? opPoint?.radiatorReturnTemp;
  const rtbPos = simRad?.rtbPos ?? opPoint?.rtbPos;
  return (
    <div className="mt-2 pt-2 border-t border-gray-100 space-y-2">
      <label className="flex items-center gap-2 text-sm text-gray-700">
        <input
          type="checkbox"
          className="nodrag"
          checked={!!rf}
          onChange={e => onUpdate({ returnFloor: e.target.checked ? { ...RETURN_FLOOR_DEFAULTS } : undefined })}
        />
        Rücklauf-Fußbodenheizung (gleicher Raum)
      </label>
      {rf && fd && (
        <>
          <p className="text-xs text-gray-400">
            Das Rücklaufwasser des Heizkörpers durchströmt anschließend die Fläche.
            Beide heizen diesen Raum; geregelt wird über das Heizkörperventil.
          </p>
          <FloorFieldsEditor fd={fd} onChange={setRf} simRad={simRad} opPoint={opPoint} />
          {T_rad !== undefined && (
            <div className="text-xs text-gray-600">
              Vorlauf Fläche (= Rücklauf Heizkörper) <span className="tabular-nums">{T_rad.toFixed(1)}</span> °C
            </div>
          )}
          <label className="flex items-center gap-2 text-sm text-gray-700 pt-1">
            <input
              type="checkbox"
              className="nodrag"
              checked={!!rtb?.enabled}
              onChange={e => setRtb({ enabled: e.target.checked })}
            />
            Rücklauftemperaturbegrenzer (RTB)
          </label>
          {rtb?.enabled && (
            <>
              <Field label="Begrenzungstemperatur">
                <NumInput value={rtb.setpoint} onChange={v => setRtb({ setpoint: v })} min={20} max={50} step={0.5} unit="°C" />
              </Field>
              <Field label="Proportionalbereich">
                <NumInput value={rtb.pBandK} onChange={v => setRtb({ pBandK: v })} min={0.5} max={10} step={0.5} unit="K" />
              </Field>
              <Field label="kVs RTB-Ventil">
                <NumInput value={rtb.kvs} onChange={v => setRtb({ kvs: v })} min={0.1} max={5} step={0.05} unit="m³/h" />
              </Field>
              <Field label="Trägheit Fühler">
                <NumInput value={rtb.sensorTimeS} onChange={v => setRtb({ sensorTimeS: v })} min={0} max={1800} step={10} unit="s" />
              </Field>
              {rtbPos !== undefined && (
                <div className="text-xs text-gray-600">
                  RTB-Stellung <span className="tabular-nums">{Math.round(rtbPos * 100)}</span> %
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

/**
 * Raum der Heizfläche. Übernommen wird beim Verlassen des Felds bzw. mit
 * Enter – sonst träte die Heizfläche beim Tippen Zwischenständen bei
 * („Bad" auf dem Weg zu „Badezimmer").
 */
function RoomNameField({ value, names, onCommit }: { value: string; names: string[]; onCommit: (v: string) => void }) {
  // Neuer Wert von außen → neu einhängen (key am Aufrufer), kein Effekt nötig
  const [draft, setDraft] = useState(value);
  const commit = (v: string) => { if (v.trim() !== value.trim()) onCommit(v.trim()); };
  return (
    <>
      <input
        type="text"
        list="hydra-room-names"
        value={draft}
        onChange={e => setDraft(e.target.value)}
        onBlur={e => commit(e.currentTarget.value)}
        onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
        placeholder="eigener Raum"
        className="nodrag w-full border border-gray-300 rounded px-2 py-1 text-sm focus:outline-none focus:ring-1 focus:ring-blue-400"
      />
      <datalist id="hydra-room-names">
        {names.map(n => <option key={n} value={n} />)}
      </datalist>
    </>
  );
}

function RadiatorPanel({
  nodeId, data, onUpdate, supplyTemp, outsideTemp, globalParams, allNodes = [],
}: {
  nodeId: string;
  data: RadiatorData;
  onUpdate: (p: Record<string, unknown>) => void;
  supplyTemp: number;
  outsideTemp: number;
  globalParams: GlobalParams;
  allNodes?: HydraNode[];
}) {
  const roomIndex = groupRooms(allNodes);
  const myRoom = roomIndex.roomOf.get(nodeId);
  const roomMates = myRoom && myRoom.memberIds.length > 1
    ? myRoom.memberIds.filter(id => id !== nodeId).map(id => String((allNodes.find(n => n.id === id)?.data as RadiatorData | undefined)?.label ?? id))
    : [];
  const hydraulics = useHydraulics();
  const opPoint = hydraulics?.radiatorFlows.find(r => r.nodeId === nodeId);
  const flowM3h_current = opPoint?.flowM3h;
  const isFloor = isFloorHeating(data);
  const control = valveControlOf(data);

  // Get actual room temperature from simulation timeline (same as hydraulics engine uses)
  const timeline = useTimeline();
  const simRad = timeline.point?.radiators.find(r => r.nodeId === nodeId);
  const roomTempActual = simRad?.roomTemp ?? data.roomStartTemp;

  // ── Ventileinsatz ────────────────────────────────────────────────────────
  const insert = getValveInsert(data.valveType);
  const designDeviation = globalParams.kvsDesignDeviationK ?? DEFAULT_DESIGN_DEVIATION_K;
  const preset = insert ? (data.valvePreset ?? insert.presetCount) : 1;
  // Wirksamer kV-Wert und Öffnungsgrad – identisch zur Engine-Berechnung
  // (`radiatorValveKv`/`radiatorValveOpening`), damit die Anzeige nie von der
  // Simulation abweicht.
  const valveDeviationNow = data.targetTemp - roomTempActual;
  const valveKvNow = radiatorValveKv(data, roomTempActual);
  const valveOpeningNow = radiatorValveOpening(data, roomTempActual);
  // Differenzdruckregler (dynamisches Ventil): begrenzt den Durchfluss und
  // verlangt dafür einen Mindest-Vordruck (Regeldruck + Verlust vor dem Regler)
  const valveCapNow = insert ? valveRegulatedFlowM3h(insert, preset, valveDeviationNow) : undefined;
  const valveRefFlowM3h = flowM3h_current ?? valveCapNow ?? 0;
  const valveRequiredNow = insert
    ? valveRequiredUpstreamPressurePa(insert, preset, valveDeviationNow, valveRefFlowM3h)
    : undefined;
  const valvePressureOk = opPoint === undefined
    || valveRequiredNow === undefined
    || opPoint.availablePressurePa >= valveRequiredNow - 1;

  const valveInputs = useMemo(
    () => ({ typeId: insert?.id ?? '', preset, designDeviation }),
    [insert?.id, preset, designDeviation]
  );
  const valveIn = useDeferredValue(valveInputs);
  const valveCurveData = useMemo(() => {
    const ins = getValveInsert(valveIn.typeId);
    if (!ins) return [] as ValveCurvePoint[];
    const steps = 40;
    return Array.from({ length: steps + 1 }, (_, i) => {
      const dev = (ins.fullOpenDeviationK * i) / steps;
      return {
        dev: Math.round(dev * 100) / 100,
        kv: Math.round(valveKvsAt(ins, valveIn.preset, dev) * 1000) / 1000,
      };
    });
  }, [valveIn]);

  // Build Q(flow) and T_RL(flow) curve using actual room temperature
  const T_room = roomTempActual;
  // Vorlauf am Verbraucher: hinter einem Mischer gilt dessen Mischtemperatur
  const T_VL = simRad?.supplyTemp ?? opPoint?.supplyTemp ?? supplyTemp;
  const Q_req = designHeatLoadW(data.roomHeatLoss, data.roomStartTemp, outsideTemp);

  // Heizlast: Q = Û · (T_Raum − T_außen), bezogen auf die **Starttemperatur** des
  // Raums (dieselbe Bezugsgröße wie im statischen Abgleich). Sie ist eine reine
  // Anzeige-/Eingabehilfe für denselben Zustandswert (`roomHeatLoss`): Eingabe
  // einer Heizlast rechnet in den Wärmeabfluss um, umgekehrt folgt die Heizlast
  // immer aus dem Wärmeabfluss.
  const heatLoadDeltaK = data.roomStartTemp - outsideTemp;
  const heatLoadW = Math.round(Q_req);
  // Ziellinie der Kennlinie: bei mehreren Heizflächen im Raum deren Anteil
  const qReqEmitter = roomMates.length > 0
    ? emitterHeatRequirements(
        syncRoomFields(allNodes), globalParams,
        id => hydraulics?.radiatorFlows.find(r => r.nodeId === id)?.supplyTemp ?? supplyTemp,
      ).get(nodeId) ?? Q_req
    : Q_req;
  const setHeatLoad = (w: number) => {
    if (!(heatLoadDeltaK > 0)) return;
    const u = w / heatLoadDeltaK;
    const clamped = Math.min(HEAT_LOSS_MAX, Math.max(HEAT_LOSS_MIN, u));
    onUpdate({ roomHeatLoss: Math.round(clamped * 1000) / 1000 });
  };

  // Kurvenparameter laufen über `useDeferredValue`: React zeichnet zuerst die
  // (billige) Knotenauswahl und die Eingabefelder, das teure Diagramm zieht
  // unterbrechbar nach. Ohne diese Trennung blockierte der Recharts-Render
  // (41 Punkte × Bisection + SVG-Aufbau) genau die Rückmeldung auf den Klick.
  // Kennlinie stationär (Fußbodenheizung: Estrich im Gleichgewicht); nur die
  // für die Wärmeabgabe relevanten Felder, damit Eingaben in anderen Feldern
  // das Diagramm nicht neu berechnen.
  const emitterKey = isFloor
    ? `floor|${data.floorArea}|${data.pipeSpacingCm}|${data.floorCoveringR}|${data.floorSystem}|${data.pipeCoverMm}`
    : `rad|${data.nominalPower}|${data.exponent}|${JSON.stringify(data.returnFloor ?? null)}`;
  const curveInputs = useMemo(
    () => ({ T_VL, T_room, emitter: data, emitterKey }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [T_VL, T_room, emitterKey]
  );
  const curveIn = useDeferredValue(curveInputs);

  // Q(flow) und T_RL(flow), berechnet aus den aufgeschobenen Kurvenparametern.
  const { curveData, Q_current, T_RL_current } = useMemo(() => {
    const { T_VL: tvl, T_room: troom, emitter } = curveIn;
    if (!(tvl > troom + 2)) {
      return { curveData: [] as CurvePoint[], Q_current: undefined as number | undefined, T_RL_current: undefined as number | undefined };
    }
    const steps = 40;
    const curveData: CurvePoint[] = Array.from({ length: steps + 1 }, (_, i) => {
      const flow = 0.01 + (0.5 * i) / steps;
      const result = computeEmitterHeat(emitter, flow, tvl, troom);
      return {
        flow: Math.round(flow * 100) / 100,
        Q: Math.round(result.roomHeatW),
        T_RL: Math.round(result.returnTemp * 10) / 10,
      };
    });
    let Q_current: number | undefined;
    let T_RL_current: number | undefined;
    if (flowM3h_current !== undefined) {
      const result = computeEmitterHeat(emitter, flowM3h_current, tvl, troom);
      Q_current = Math.round(result.roomHeatW);
      T_RL_current = Math.round(result.returnTemp * 10) / 10;
    }
    return { curveData, Q_current, T_RL_current };
  }, [curveIn, flowM3h_current]);

  return (
    <>
      <Section title="Bezeichnung & Beschreibung">
        <Field label="Bezeichnung">
          <TextInput value={data.label} onChange={v => onUpdate({ label: v })} />
        </Field>
        <Field label="Beschreibung">
          <TextareaInput 
            value={data.description || ''} 
            onChange={v => onUpdate({ description: v || undefined })} 
            placeholder="Optional: Beschreibung dieses Heizkörpers"
          />
        </Field>
        <Field label="Raum">
          <RoomNameField
            key={data.room ?? ''}
            value={data.room ?? ''}
            names={roomNames(allNodes)}
            onCommit={v => onUpdate({ room: v || undefined })}
          />
        </Field>
        <p className="text-xs text-gray-400 -mt-1">
          {roomMates.length > 0
            ? `Gemeinsamer Raum mit ${roomMates.join(', ')}: Solltemperatur, Raummodell und Fremdwärme gelten für alle; die Heizlast wird bei der Auslegung nach Leistung aufgeteilt.`
            : 'Mehrere Heizflächen in einem Raum (z. B. zwei Heizkörper oder mehrere FBH-Kreise): gleichen Raumnamen eintragen.'}
        </p>
      </Section>
      <Section title="Heizfläche">
        <Field label="Art">
          <select
            className="nodrag w-full border border-gray-300 rounded px-2 py-1 text-sm bg-white"
            value={isFloor ? 'floor' : 'radiator'}
            onChange={e => {
              if (e.target.value === 'floor') {
                onUpdate({
                  emitterType: 'floor',
                  floorArea: data.floorArea ?? FLOOR_DEFAULTS.floorArea,
                  pipeSpacingCm: data.pipeSpacingCm ?? FLOOR_DEFAULTS.pipeSpacingCm,
                  floorCoveringR: data.floorCoveringR ?? FLOOR_DEFAULTS.floorCoveringR,
                  screedThicknessCm: data.screedThicknessCm ?? FLOOR_DEFAULTS.screedThicknessCm,
                  valveControl: data.valveControl ?? 'on-off',
                });
              } else {
                onUpdate({ emitterType: undefined });
              }
            }}
          >
            <option value="radiator">Heizkörper (EN 442)</option>
            <option value="floor">Fußbodenheizung (EN 1264)</option>
          </select>
        </Field>
        {isFloor ? (
          <>
            <FloorFieldsEditor fd={data} onChange={onUpdate} simRad={simRad} opPoint={opPoint} />
          </>
        ) : (
          <>
            <RadiatorRatingEditor data={data} onUpdate={onUpdate} />
            <ReturnFloorEditor data={data} onUpdate={onUpdate} simRad={simRad} opPoint={opPoint} />
          </>
        )}
      </Section>
      <Section title="Regelung">
        <Field label="Regelart">
          <select
            className="nodrag w-full border border-gray-300 rounded px-2 py-1 text-sm bg-white"
            value={control}
            onChange={e => onUpdate({ valveControl: e.target.value === 'thermostat' ? undefined : e.target.value })}
          >
            <option value="thermostat">Thermostatkopf (proportional)</option>
            <option value="on-off">Raumthermostat + Stellantrieb (auf/zu)</option>
            <option value="open">ungeregelt (Ventil offen)</option>
          </select>
        </Field>
        {control === 'on-off' && (
          <>
            <Field label="Schaltdifferenz">
              <NumInput value={data.thermostatHysteresisK ?? DEFAULT_THERMOSTAT_HYSTERESIS_K} onChange={v => onUpdate({ thermostatHysteresisK: v })} min={0} max={4} step={0.1} unit="K" />
            </Field>
            <Field label="Laufzeit Stellantrieb">
              <NumInput value={data.actuatorRunTime ?? DEFAULT_ACTUATOR_RUN_TIME_S} onChange={v => onUpdate({ actuatorRunTime: v })} min={0} max={900} step={10} unit="s" />
            </Field>
            <p className="text-xs text-gray-400">
              Auf unterhalb {(data.targetTemp - (data.thermostatHysteresisK ?? DEFAULT_THERMOSTAT_HYSTERESIS_K) / 2).toFixed(2)} °C,
              zu oberhalb {(data.targetTemp + (data.thermostatHysteresisK ?? DEFAULT_THERMOSTAT_HYSTERESIS_K) / 2).toFixed(2)} °C.
              Das Ventil arbeitet mit dem Voll-offen-kV der Voreinstellung.
            </p>
          </>
        )}
        {control === 'open' && (
          <p className="text-xs text-gray-400">
            Ventil dauerhaft offen – die Leistung regelt sich nur über den Selbstregeleffekt
            (Abstand Heizfläche ↔ Raum) und die Vorlauftemperatur.
          </p>
        )}
      </Section>
      <Section title={isFloor ? 'Ventil (Heizkreisverteiler)' : 'Thermostatventil'}>
        <Field label="Zieltemperatur">
          <NumInput value={data.targetTemp} onChange={v => onUpdate({ targetTemp: v })} min={12} max={28} step={0.5} unit="°C" />
        </Field>
        <Field label="Ventileinsatz">
          <select
            className="nodrag w-full border border-gray-300 rounded px-2 py-1 text-sm bg-white"
            value={data.valveType ?? ''}
            onChange={e => {
              const id = e.target.value;
              if (!id) { onUpdate({ valveType: undefined, valvePreset: undefined, valveFlowSettingLpm: undefined }); return; }
              const ins = getValveInsert(id);
              onUpdate({ valveType: id, valvePreset: ins ? clampPreset(ins, data.valvePreset ?? ins.presetCount) : 1, valveFlowSettingLpm: undefined });
            }}
          >
            <option value="">— Altdaten (konstanter kV) —</option>
            {VALVE_INSERTS.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </Field>
        {insert ? (
          <>
            {insert.stepless ? (
              <>
                <Field label="Stellung (stufenlos)">
                  <NumInput value={preset} onChange={v => onUpdate({ valvePreset: v, valveFlowSettingLpm: undefined })}
                    min={1} max={insert.presetCount} step={0.01} unit={`von ${insert.presetCount}`} />
                </Field>
                <div className="text-xs text-gray-700">
                  Durchflussmesser einstellen auf:{' '}
                  <span className="font-medium">
                    {data.valveFlowSettingLpm !== undefined
                      ? `${data.valveFlowSettingLpm.toFixed(2).replace('.', ',')} l/min`
                      : '— (Auslegung starten)'}
                  </span>
                </div>
              </>
            ) : (
            <Field label="Voreinstellung">
              <select
                className="nodrag w-full border border-gray-300 rounded px-2 py-1 text-sm bg-white"
                value={preset}
                onChange={e => onUpdate({ valvePreset: Number(e.target.value) })}
              >
                {valvePresets(insert).map(p => {
                  const cap = valveRegulatedFlowM3h(insert, p, designDeviation);
                  return (
                    <option key={p} value={p}>
                      {p} — {valveKvsAt(insert, p, designDeviation).toFixed(2)} m³/h bei {designDeviation} K
                      {cap !== undefined ? ` (Regler max. ${cap.toFixed(2)} m³/h)` : ''}
                    </option>
                  );
                })}
              </select>
            </Field>
            )}
            <div className="text-xs text-gray-600 space-y-0.5">
              <div>
                kV: {insert.curves.map(c => `${c.deviationK} K: ${valveKvsAt(insert, preset, c.deviationK).toFixed(2)}`).join(' · ')}
                {' '}· voll offen (≥{insert.fullOpenDeviationK} K): {valveKvsAt(insert, preset, insert.fullOpenDeviationK).toFixed(2)}
                {insert.upstreamKvs && insert.upstreamKvs.length > 0 && (
                  <> · vor dem Regler: kV {insert.upstreamKvs.join(' + ')}</>
                )}
              </div>
              {valveCapNow !== undefined && (
                <div className="text-amber-700">
                  Differenzdruckregler {((insert.regulatedDpPa ?? 0) / 100).toFixed(0)} mbar:
                  Durchfluss auf max. <span className="font-medium">{valveCapNow.toFixed(3)} m³/h</span> begrenzt
                  (druckunabhängig)
                </div>
              )}
              {valveRequiredNow !== undefined && (
                <div className={valvePressureOk ? 'text-gray-500' : 'text-amber-700'}>
                  Vordruck-Bedarf bei {valveRefFlowM3h.toFixed(3)} m³/h:&nbsp;
                  <span className="tabular-nums">{paToMbar(valveRequiredNow).toFixed(0)}</span> mbar
                  {' '}({((insert.regulatedDpPa ?? 0) / 100).toFixed(0)} mbar Regeldruck
                  {' + '}{paToMbar(valveRequiredNow - (insert.regulatedDpPa ?? 0)).toFixed(0)} mbar Verlust vor dem Regler)
                  {opPoint !== undefined && (
                    <> · verfügbar <span className="tabular-nums">{paToMbar(opPoint.availablePressurePa).toFixed(0)}</span> mbar
                      {valvePressureOk ? ' ✓' : ' – reicht nicht, der Regler kann nicht regeln'}</>
                  )}
                </div>
              )}
              <div>
                Betrieb: ΔT <span className="tabular-nums">{valveDeviationNow.toFixed(1)}</span> K →
                {' '}<span className="font-medium text-teal-700">{valveKvNow.toFixed(3)} m³/h</span>
                {' '}(Öffnung {(valveOpeningNow * 100).toFixed(0)} %)
              </div>
              <div className="text-gray-400">
                Auslegung für {(globalParams.kvsDesignDeviationK ?? designDeviation).toFixed(1)} K Regelabweichung
              </div>
            </div>
            {valveCurveData.length > 0 && (
              <DeferredChartMount height={120}>
                <ValveCurveChart
                  curveData={valveCurveData}
                  designDeviation={valveIn.designDeviation}
                  operatingDeviation={valveDeviationNow}
                />
              </DeferredChartMount>
            )}
            {insert.description && <p className="text-xs text-gray-400">{insert.description}</p>}
          </>
        ) : (
          <>
            <Field label="Ventil kVs">
              <NumInput value={data.kVs} onChange={v => onUpdate({ kVs: v })} min={0.01} max={5} step={0.01} unit="m³/h" />
            </Field>
            <p className="text-xs text-gray-400">
              Ohne Ventileinsatz gilt der konstante kV-Wert mit linearem Hub
              (Proportionalbereich {data.proportionalBand ?? 2} K). Über „⚙ Voreinstellungen auslegen”
              im Werkzeugkasten wird allen Heizkörpern ein Ventileinsatz zugewiesen.
            </p>
          </>
        )}
      </Section>
      {!isFloor && (
        <Section title="Rücklaufverschraubung">
          <FittingEditor
            kind="lockshield"
            value={data.lockshield}
            onChange={v => onUpdate({ lockshield: v })}
            flowM3h={opPoint?.flowM3h}
            hint={insert && insert.presetCount === 1
              ? 'Das Thermostatventil hat keine Voreinstellung – „⚙ Voreinstellungen auslegen“ stellt die Rücklaufverschraubung ein.'
              : 'Bleibt bei „⚙ Voreinstellungen auslegen“ wie eingestellt (abgeglichen wird über die Ventilvoreinstellung).'}
          />
        </Section>
      )}
      <Section title={roomMates.length > 0 ? `Raummodell – ${myRoom!.name} (alle ${roomMates.length + 1} Heizflächen)` : 'Raummodell'}>
        <Field label="Starttemperatur">
          <NumInput value={data.roomStartTemp} onChange={v => onUpdate({ roomStartTemp: v })} min={-10} max={40} unit="°C" />
        </Field>
        <Field label="Wärmekapazität">
          <NumInput value={data.roomHeatCapacity} onChange={v => onUpdate({ roomHeatCapacity: v })} min={1} max={1000} step={5} unit="Wh/K" />
        </Field>
        <Field label="Wärmeabfluss">
          <NumInput value={data.roomHeatLoss} onChange={v => onUpdate({ roomHeatLoss: v })} min={HEAT_LOSS_MIN} max={HEAT_LOSS_MAX} step={5} unit="W/K" />
        </Field>
        <Field label="Heizlast (Starttemperatur)">
          <NumInput
            value={heatLoadW}
            onChange={setHeatLoad}
            min={Math.round(HEAT_LOSS_MIN * heatLoadDeltaK)}
            max={Math.round(HEAT_LOSS_MAX * heatLoadDeltaK)}
            step={50}
            unit="W"
            disabled={heatLoadDeltaK <= 0}
          />
        </Field>
        <p className="text-xs text-gray-400 -mt-1">
          {heatLoadDeltaK > 0
            ? `ΔT = ${heatLoadDeltaK.toFixed(1)} K (Start ${data.roomStartTemp.toFixed(1)} °C − Außen ${outsideTemp.toFixed(1)} °C) · `
              + 'Eingabe rechnet in den Wärmeabfluss um (Û = Heizlast / ΔT).'
            : 'Starttemperatur liegt nicht über der Außentemperatur – keine Heizlast.'}
        </p>
      </Section>
      {globalParams.externalHeatSources.length > 0 && (
        <Section title="Fremdwärmequellen">
          <p className="text-xs text-gray-500 mb-2">Zugeordnete Wärmequellen:</p>
          <div className="space-y-1.5">
            {globalParams.externalHeatSources.map(source => {
              const isAssigned = (data.externalHeatSourceIds ?? []).includes(source.id);
              return (
                <label key={source.id} className="flex items-center gap-2 text-sm cursor-pointer hover:bg-gray-50 p-1 rounded">
                  <input
                    type="checkbox"
                    checked={isAssigned}
                    onChange={e => {
                      const newIds = e.target.checked
                        ? [...(data.externalHeatSourceIds ?? []), source.id]
                        : (data.externalHeatSourceIds ?? []).filter(id => id !== source.id);
                      onUpdate({ externalHeatSourceIds: newIds });
                    }}
                    className="nodrag"
                  />
                  <span className="text-gray-700 flex-1">{source.label}</span>
                </label>
              );
            })}
          </div>
        </Section>
      )}
      {curveData.length > 0 && (
        <Section title={isFloor ? 'Kennlinie (EN 1264, stationär)' : 'Kennlinie (EN 442)'}>
          <p className="text-xs text-gray-400 -mt-1 mb-1">Q & T_RL über Volumenstrom bei T_VL={curveIn.T_VL.toFixed(0)} °C, T_Raum={curveIn.T_room.toFixed(1)} °C</p>
          <DeferredChartMount height={140}>
            <RadiatorCurveChart
              curveData={curveData}
              qReq={qReqEmitter}
              flow={flowM3h_current}
              qCurrent={Q_current}
              trlCurrent={T_RL_current}
            />
          </DeferredChartMount>
          {flowM3h_current !== undefined && Q_current !== undefined && T_RL_current !== undefined && (
            <p className="text-xs text-center text-gray-500 -mt-1">
              Betriebspunkt: Flow={flowM3h_current.toFixed(3)} m³/h · Q={Q_current.toFixed(0)} W · T_RL={T_RL_current.toFixed(1)} °C
            </p>
          )}
        </Section>
      )}
    </>
  );
}

// ── Phase 13 panels ──────────────────────────────────────────────────────────

function SensorField({
  label, sensor, bufferLayers, allNodes, onChange, preferredNodeId,
}: {
  label: string;
  sensor: GeneratorSensor;
  bufferLayers: number;
  allNodes: HydraNode[];
  onChange: (s: GeneratorSensor) => void;
  /** Knoten, der bei Auswahl eines Knoten-Sensors voreingestellt wird (z. B. der Erzeuger selbst). */
  preferredNodeId?: string;
}) {
  const firstNodeId = preferredNodeId ?? allNodes[0]?.id ?? '';
  return (
    <Field label={label}>
      <div className="flex flex-col gap-1">
        <label className="flex items-center gap-1 text-xs">
          <input type="radio" name={`sensor-${label}`} value="buffer-layer"
            checked={sensor.type === 'buffer-layer'}
            onChange={() => onChange({ type: 'buffer-layer', layerIndex: Math.max(0, bufferLayers - 1) })}
          />
          Pufferspeicher-Schicht
        </label>
        {sensor.type === 'buffer-layer' && (
          <div className="ml-4 flex items-center gap-1">
            <NumInput
              value={sensor.layerIndex}
              onChange={v => onChange({ type: 'buffer-layer', layerIndex: Math.round(v) })}
              min={0} max={Math.max(0, bufferLayers - 1)} step={1}
            />
            <span className="text-xs text-gray-400 shrink-0">
              ({sensor.layerIndex === 0 ? 'Boden' : sensor.layerIndex >= bufferLayers - 1 ? 'Kopf' : `Schicht ${sensor.layerIndex}`})
            </span>
          </div>
        )}
        <label className="flex items-center gap-1 text-xs">
          <input type="radio" name={`sensor-${label}`} value="node"
            checked={sensor.type === 'node'}
            onChange={() => onChange({ type: 'node', nodeId: firstNodeId })}
          />
          Knoten – Rücklauftemperatur (RL)
        </label>
        {sensor.type === 'node' && (
          <select
            className="nodrag ml-4 border border-gray-300 rounded px-1 py-0.5 text-xs"
            value={sensor.nodeId}
            onChange={e => onChange({ type: 'node', nodeId: e.target.value })}
          >
            {allNodes.map(n => (
              <option key={n.id} value={n.id}>{(n.data as any).label || n.id} ({n.type})</option>
            ))}
          </select>
        )}
        <label className="flex items-center gap-1 text-xs">
          <input type="radio" name={`sensor-${label}`} value="node-supply"
            checked={sensor.type === 'node-supply'}
            onChange={() => onChange({ type: 'node-supply', nodeId: firstNodeId })}
          />
          Knoten – Vorlauftemperatur (VL)
        </label>
        {sensor.type === 'node-supply' && (
          <select
            className="nodrag ml-4 border border-gray-300 rounded px-1 py-0.5 text-xs"
            value={sensor.nodeId}
            onChange={e => onChange({ type: 'node-supply', nodeId: e.target.value })}
          >
            {allNodes.map(n => (
              <option key={n.id} value={n.id}>{(n.data as any).label || n.id} ({n.type})</option>
            ))}
          </select>
        )}
      </div>
    </Field>
  );
}

function LockoutTable({ periods, onChange }: {
  periods: LockoutPeriod[];
  onChange: (p: LockoutPeriod[]) => void;
}) {
  const toHHMM = (sec: number) => {
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  };
  const fromHHMM = (s: string) => {
    const [h, m] = s.split(':').map(Number);
    return ((h || 0) * 3600 + (m || 0) * 60);
  };
  return (
    <div className="flex flex-col gap-1">
      {periods.map((p, i) => (
        <div key={i} className="flex items-center gap-1">
          <input type="time" value={toHHMM(p.startTime)} className="nodrag text-xs border rounded px-1 py-0.5"
            onChange={e => { const n = [...periods]; n[i] = { ...n[i], startTime: fromHHMM(e.target.value) }; onChange(n); }} />
          <span className="text-xs text-gray-400">–</span>
          <input type="time" value={toHHMM(p.endTime)} className="nodrag text-xs border rounded px-1 py-0.5"
            onChange={e => { const n = [...periods]; n[i] = { ...n[i], endTime: fromHHMM(e.target.value) }; onChange(n); }} />
          <button onClick={() => onChange(periods.filter((_, j) => j !== i))}
            className="nodrag text-xs text-red-400 hover:text-red-600 px-1">✕</button>
        </div>
      ))}
      <button onClick={() => onChange([...periods, { startTime: 0, endTime: 3600 }])}
        className="nodrag text-xs text-blue-600 hover:underline text-left">+ Sperrzeit hinzufügen</button>
    </div>
  );
}

const secToHHMM = (sec: number) => {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
};
const hhmmToSec = (s: string) => {
  const [h, m] = s.split(':').map(Number);
  return ((h || 0) * 3600 + (m || 0) * 60);
};

/**
 * Abtauvorgänge bearbeiten.
 *
 * Ein Vorgang ist zeitlich in drei Abschnitte gegliedert (Pause → Entzug →
 * Pause). Während der Pausen läuft die Umwälzpumpe weiter, die Leistung ist 0;
 * während des Entzugs wird dem Umlaufwasser die angegebene Leistung entzogen
 * (der Vorlauf wird kälter als der Rücklauf) und der Sollwert der
 * Erzeugerpumpe um den Boost angehoben.
 */
function DefrostTable({ events, onChange }: {
  events: DefrostEvent[];
  onChange: (e: DefrostEvent[]) => void;
}) {
  const patch = (i: number, p: Partial<DefrostEvent>) => {
    const next = [...events];
    next[i] = { ...next[i], ...p };
    onChange(next);
  };
  return (
    <div className="flex flex-col gap-2">
      {events.length === 0 && (
        <p className="text-xs text-gray-400">Keine Abtauvorgänge konfiguriert.</p>
      )}
      {events.map((e, i) => {
        const total = Math.max(0, e.pauseBefore) + Math.max(0, e.extractDuration) + Math.max(0, e.pauseAfter);
        return (
          <div key={e.id ?? i} className="border border-gray-200 rounded p-2 flex flex-col gap-1">
            <div className="flex items-center gap-1">
              <span className="text-xs font-semibold text-gray-600">Abtauvorgang {i + 1}</span>
              <span className="text-[10px] text-gray-400 ml-auto">{total.toFixed(0)} s gesamt</span>
              <button onClick={() => onChange(events.filter((_, j) => j !== i))}
                className="nodrag text-xs text-red-400 hover:text-red-600 px-1">✕</button>
            </div>
            <Field label="Startzeitpunkt">
              <input type="time" value={secToHHMM(e.startTime)}
                className="nodrag w-full border border-gray-300 rounded px-2 py-1 text-sm"
                onChange={ev => patch(i, { startTime: hhmmToSec(ev.target.value) })} />
            </Field>
            <Field label="Pause vorher (Pumpe an)">
              <NumInput value={e.pauseBefore} onChange={v => patch(i, { pauseBefore: v })} min={0} max={7200} step={10} unit="s" />
            </Field>
            <Field label="Entzugsleistung">
              <NumInput value={e.extractPowerW} onChange={v => patch(i, { extractPowerW: v })} min={0} max={50000} step={100} unit="W" />
            </Field>
            <Field label="Entzugsdauer">
              <NumInput value={e.extractDuration} onChange={v => patch(i, { extractDuration: v })} min={0} max={7200} step={10} unit="s" />
            </Field>
            <Field label="Pause nachher (Pumpe an)">
              <NumInput value={e.pauseAfter} onChange={v => patch(i, { pauseAfter: v })} min={0} max={7200} step={10} unit="s" />
            </Field>
            <Field label="Pumpen-Boost während Entzug">
              <NumInput value={e.pumpBoostPercent} onChange={v => patch(i, { pumpBoostPercent: v })} min={0} max={200} step={5} unit="%" />
            </Field>
          </div>
        );
      })}
      <button onClick={() => onChange([...events, createDefrostEvent(0)])}
        className="nodrag text-xs text-blue-600 hover:underline text-left">+ Abtauvorgang hinzufügen</button>
      <p className="text-[10px] text-gray-400">
        Boost erhöht den Sollwert der Erzeugerpumpe (Druck bzw. Volumenstrom); eine
        aktive Pumpenkurve (Envelope) begrenzt ihn physikalisch.
      </p>
    </div>
  );
}

/**
 * Kennlinie der integrierten Erzeugerpumpe. Gilt in allen Betriebsarten als
 * Grenze, sobald aktiviert: auch eine Volumenstrom-Vorgabe ist nur erreichbar,
 * soweit die Förderhöhe reicht.
 */
function GeneratorPumpCurve({ data, onUpdate }: { data: HeatGeneratorData; onUpdate: (p: Record<string, unknown>) => void }) {
  const hasTable = !!normalizePumpCurve(data.pumpCurvePoints);
  const hyd = useHydraulics();
  const operating = hyd && !hyd.error
    ? (hyd.primaryFlowM3h !== undefined && hyd.primaryPumpPressurePa !== undefined
      ? { flowM3h: hyd.primaryFlowM3h, pressurePa: hyd.primaryPumpPressurePa }
      : { flowM3h: hyd.totalFlowM3h, pressurePa: hyd.pumpPressurePa })
    : undefined;
  return (
    <>
      <label className="flex items-center gap-2 text-xs text-gray-600 cursor-pointer">
        <input type="checkbox" checked={!!(data.pumpApplyCurveLimit)}
          onChange={e => onUpdate({ pumpApplyCurveLimit: e.target.checked })} />
        Pumpenkennlinie begrenzt die Betriebsart
      </label>
      <PumpCurveEditor points={data.pumpCurvePoints} onChange={p => onUpdate({ pumpCurvePoints: p })} />
      {!hasTable && (
        <>
          <Field label="Max. Förderhöhe (Pumpenkurve)">
            <NumInput value={data.pumpMaxHead ?? 3} onChange={v => onUpdate({ pumpMaxHead: v })} min={0.5} max={50} step={0.5} unit="m" />
          </Field>
          <Field label="Max. Leistung (Pumpenkurve)">
            <NumInput value={data.pumpMaxPower ?? 200} onChange={v => onUpdate({ pumpMaxPower: v })} min={1} max={5000} step={10} unit="W" />
          </Field>
        </>
      )}
      {(data.pumpApplyCurveLimit || hasTable) && (
        <DeferredChartMount height={230}>
          <PumpCurveDiagram
            maxHead={data.pumpMaxHead ?? 3} maxPower={data.pumpMaxPower ?? 200}
            curvePoints={data.pumpCurvePoints} operating={data.pumpApplyCurveLimit ? operating : undefined}
          />
        </DeferredChartMount>
      )}
      {hasTable && !data.pumpApplyCurveLimit && (
        <p className="text-xs text-amber-600">Kennlinie hinterlegt, aber nicht aktiv – Häkchen oben setzen.</p>
      )}
    </>
  );
}

function HeatGeneratorPanel({
  nodeId, data, onUpdate, allNodes,
}: { nodeId: string; data: HeatGeneratorData; onUpdate: (p: Record<string, unknown>) => void; allNodes: HydraNode[] }) {
  const bufferNode = allNodes.find(n => n.type === 'buffer');
  const bufLayers = bufferNode ? (bufferNode.data as BufferData).bufferLayers : 10;
  // Startauswahl: der Erzeuger regelt standardmäßig seine eigene Vorlauftemperatur
  const sensor = data.sensor ?? { type: 'node-supply' as const, nodeId };

  return (
    <>
      <Section title="Bezeichnung & Beschreibung">
        <Field label="Bezeichnung">
          <TextInput value={data.label} onChange={v => onUpdate({ label: v })} />
        </Field>
        <Field label="Beschreibung">
          <TextareaInput value={data.description || ''} onChange={v => onUpdate({ description: v || undefined })}
            placeholder="Optional" />
        </Field>
      </Section>

      <Section title="Betriebsart">
        <Field label="Modus">
          <select value={data.mode} onChange={e => onUpdate({ mode: e.target.value })}
            className="nodrag w-full border border-gray-300 rounded px-2 py-1 text-sm">
            <option value="variable">Variable Leistung (I-Regler)</option>
            <option value="on-off">Ein/Aus (Zweipunktregler)</option>
            <option value="constant">Konstante Leistung</option>
          </select>
        </Field>
        <Field label="Maximalleistung">
          <NumInput value={data.maxPower} onChange={v => onUpdate({ maxPower: v })} min={100} max={100000} step={100} unit="W" />
        </Field>
        <Field label="Minimalleistung">
          <NumInput value={data.minPower} onChange={v => onUpdate({ minPower: v })} min={0} max={data.maxPower} step={100} unit="W" />
        </Field>
      </Section>

      {data.mode === 'variable' && (
        <Section title="Variable Leistung – Regelung">
          <p className="text-xs text-gray-400 -mt-1">
            Reiner I-Regler: die Leistung läuft bei 1 K Regelabweichung in Ti Sekunden
            von 0 auf 100 %. Die Schrittbegrenzung deckelt zusätzlich die Änderungs-
            geschwindigkeit (in % der Maximalleistung je 60 s, 0 = aus).
          </p>
          <Field label="Zieltemperatur">
            <NumInput value={data.targetTemp} onChange={v => onUpdate({ targetTemp: v })} min={20} max={95} step={1} unit="°C" />
          </Field>
          <Field label="Integralzeit Ti">
            <NumInput value={(data.integralTime as number) ?? 120} onChange={v => onUpdate({ integralTime: v })} min={10} max={3600} step={10} unit="s" />
          </Field>
          <p className="text-xs text-gray-400">Empfehlung: 300–2000 s.</p>
          <Field label="Schrittbegrenzung je 60 s">
            <NumInput
              value={(data.maxPowerStepPercentPerMin as number) ?? DEFAULT_MAX_POWER_STEP_PERCENT_PER_MIN}
              onChange={v => onUpdate({ maxPowerStepPercentPerMin: v })}
              min={0} max={100} step={5} unit={''} />
          </Field>
          <p className="text-xs text-gray-400">
            Änderung der Leistung höchstens um diesen Anteil der Maximalleistung je 60 s –
            unabhängig vom Regelfehler (Slew Rate, z. B. Verdichterschutz).
            {' '}Aktuell ≈ {Math.round(data.maxPower * (((data.maxPowerStepPercentPerMin as number) ?? DEFAULT_MAX_POWER_STEP_PERCENT_PER_MIN) / 100))} W/min.
            0 = Begrenzung aus.
          </p>
          <SensorField label="Temperatursensor" sensor={sensor} bufferLayers={bufLayers}
            allNodes={allNodes} preferredNodeId={nodeId} onChange={s => onUpdate({ sensor: s })} />
        </Section>
      )}

      {data.mode === 'on-off' && (
        <Section title="Ein/Aus – Regelung">
          <Field label="Einschalttemperatur">
            <NumInput value={data.onTemp} onChange={v => onUpdate({ onTemp: v })} min={20} max={90} step={1} unit="°C" />
          </Field>
          <Field label="Ausschalttemperatur">
            <NumInput value={data.offTemp} onChange={v => onUpdate({ offTemp: v })} min={20} max={95} step={1} unit="°C" />
          </Field>
          <SensorField label="Temperatursensor" sensor={sensor} bufferLayers={bufLayers}
            allNodes={allNodes} preferredNodeId={nodeId} onChange={s => onUpdate({ sensor: s })} />
        </Section>
      )}

      <Section title="Integrierte Kreispumpe">
        <p className="text-xs text-gray-400 -mt-1">Treibt den Kreislauf direkt – kein separater Pumpen-Knoten nötig.</p>
        <Field label="Modus">
          <select value={data.pumpMode} onChange={e => onUpdate({ pumpMode: e.target.value })}
            className="nodrag w-full border border-gray-300 rounded px-2 py-1 text-sm">
            <option value="constant">Konstanter Volumenstrom</option>
            <option value="constant-pressure">Konstantdruck</option>
            <option value="proportional-pressure">Proportionaldruck</option>
            <option value="proportional">Proportional zur Leistung</option>
            <option value="follow-secondary">Gleich Sekundärkreis</option>
          </select>
        </Field>
        {data.pumpMode === 'constant' && (
          <Field label="Volumenstrom">
            <NumInput value={data.pumpConstantFlow} onChange={v => onUpdate({ pumpConstantFlow: v })} min={0.05} max={10} step={0.05} unit="m³/h" />
          </Field>
        )}
        {data.pumpMode === 'constant-pressure' && (
          <Field label="Förderdruck">
            <NumInput value={paToMbar((data.pumpConstantPressure as number) ?? ((data.pumpMaxHead as number ?? 3) * 10000))}
              onChange={v => onUpdate({ pumpConstantPressure: mbarToPa(v) })} min={5} max={2000} step={5} unit={MBAR} />
          </Field>
        )}
        <GeneratorPumpCurve data={data} onUpdate={onUpdate} />
        {data.pumpMode === 'proportional-pressure' && (
          <Field label="Auslegungsvolumenstrom">
            <NumInput value={data.pumpMaxFlow} onChange={v => onUpdate({ pumpMaxFlow: v })} min={0.05} max={10} step={0.05} unit="m³/h" />
          </Field>
        )}
        {data.pumpMode === 'proportional' && (
          <>
            <Field label="Min-Volumenstrom (bei Minleistung)">
              <NumInput value={data.pumpMinFlow} onChange={v => onUpdate({ pumpMinFlow: v })} min={0.01} max={5} step={0.05} unit="m³/h" />
            </Field>
            <Field label="Max-Volumenstrom (bei Maxleistung)">
              <NumInput value={data.pumpMaxFlow} onChange={v => onUpdate({ pumpMaxFlow: v })} min={0.05} max={10} step={0.05} unit="m³/h" />
            </Field>
          </>
        )}
      </Section>

      <Section title="Betriebsgrenzen">
        <Field label="Mindestvolumenstrom">
          <NumInput value={(data.minFlowM3h as number) ?? 0} onChange={v => onUpdate({ minFlowM3h: v })}
            min={0} max={5} step={0.01} unit="m³/h" />
        </Field>
        <p className="text-xs text-gray-400">
          Unterschreitet der tatsächliche Durchfluss diesen Wert, geht die Leistung auf 0
          (Brenner-/Verdichterschutz). 0 = Grenze aus.
        </p>
      </Section>

      <Section title="Sperrzeiten">
        <LockoutTable periods={data.lockoutPeriods ?? []} onChange={p => onUpdate({ lockoutPeriods: p })} />
      </Section>

      <Section title="Abtauung">
        <p className="text-xs text-gray-400 -mt-1">
          Ablauf je Vorgang: Pause (Pumpe an, Leistung 0) → Wärmeentzug aus dem
          Umlaufwasser (VL wird kälter als RL, Pumpe mit Boost) → Pause.
        </p>
        <DefrostTable events={data.defrostEvents ?? []} onChange={e => onUpdate({ defrostEvents: e })} />
      </Section>
    </>
  );
}

function BufferPanel({ data, onUpdate }: { data: BufferData; onUpdate: (p: Record<string, unknown>) => void }) {
  return (
    <>
      <Section title="Bezeichnung & Beschreibung">
        <Field label="Bezeichnung">
          <TextInput value={data.label} onChange={v => onUpdate({ label: v })} />
        </Field>
        <Field label="Beschreibung">
          <TextareaInput value={data.description || ''} onChange={v => onUpdate({ description: v || undefined })}
            placeholder="Optional" />
        </Field>
      </Section>
      <Section title="Topologie">
        <Field label="Hydraulische Einbindung">
          <select value={data.topology} onChange={e => onUpdate({ topology: e.target.value })}
            className="nodrag w-full border border-gray-300 rounded px-2 py-1 text-sm">
            <option value="parallel">4-Anschluss (Parallelhydraulik)</option>
            <option value="series-return">2-Anschluss (Reihen-Rücklaufspeicher)</option>
          </select>
        </Field>
      </Section>
      <Section title="Pufferspeicher">
        <Field label="Speichervolumen">
          <NumInput value={data.bufferVolume} onChange={v => onUpdate({ bufferVolume: v })} min={50} max={5000} step={50} unit="L" />
        </Field>
        <Field label="Schichten">
          <NumInput value={data.bufferLayers} onChange={v => onUpdate({ bufferLayers: Math.round(v) })} min={3} max={30} step={1} />
        </Field>
        <Field label="Starttemperatur">
          <NumInput value={data.bufferInitTemp} onChange={v => onUpdate({ bufferInitTemp: v })} min={10} max={90} unit="°C" />
        </Field>
        <Field label="Wärmeverlust">
          <NumInput value={data.bufferHeatLoss} onChange={v => onUpdate({ bufferHeatLoss: v })} min={0} max={50} step={0.5} unit="W/K" />
        </Field>
        <Field label="Turbulenzfaktor α">
          <NumInput value={data.turbulenceFactor} onChange={v => onUpdate({ turbulenceFactor: v })} min={0.005} max={0.1} step={0.005} />
        </Field>
      </Section>
    </>
  );
}

function FlowBypassPanel({ data, onUpdate }: { data: FlowBypassData; onUpdate: (p: Record<string, unknown>) => void }) {
  return (
    <>
      <Section title="Bezeichnung & Beschreibung">
        <Field label="Bezeichnung">
          <TextInput value={data.label} onChange={v => onUpdate({ label: v })} />
        </Field>
        <Field label="Beschreibung">
          <TextareaInput value={data.description || ''} onChange={v => onUpdate({ description: v || undefined })}
            placeholder="Optional" />
        </Field>
      </Section>
      <Section title="Überströmventil">
        <Field label="Mindestvolumenstrom">
          <NumInput value={data.minFlow} onChange={v => onUpdate({ minFlow: v })} min={0.01} max={10} step={0.05} unit="m³/h" />
        </Field>
        <Field label="kVs (Ventil voll offen)">
          <NumInput value={data.kVs} onChange={v => onUpdate({ kVs: v })} min={0.01} max={20} step={0.1} unit="m³/h" />
        </Field>
        <Field label="Proportionalzone">
          <NumInput value={data.proportionalBand} onChange={v => onUpdate({ proportionalBand: v })} min={0.01} max={2} step={0.01} unit="m³/h" />
        </Field>
        <p className="text-xs text-gray-400">Öffnet wenn Kreisvolumenstrom &lt; Mindestvolumenstrom</p>
      </Section>
    </>
  );
}

function MixerPanel({ nodeId, data, onUpdate }: { nodeId: string; data: MixerData; onUpdate: (p: Record<string, unknown>) => void }) {
  const hyd = useHydraulics()?.mixers?.find(m => m.nodeId === nodeId);
  const sim = useTimeline().point?.mixers?.find(m => m.nodeId === nodeId);
  return (
    <>
      <Section title="Bezeichnung & Beschreibung">
        <Field label="Bezeichnung">
          <TextInput value={data.label} onChange={v => onUpdate({ label: v })} />
        </Field>
        <Field label="Beschreibung">
          <TextareaInput value={data.description || ''} onChange={v => onUpdate({ description: v || undefined })}
            placeholder="Optional" />
        </Field>
      </Section>
      <Section title="Mischer">
        <Field label="Soll-Vorlauftemperatur">
          <NumInput value={data.targetTemp} onChange={v => onUpdate({ targetTemp: v })} min={20} max={80} step={0.5} unit="°C" />
        </Field>
        <Field label="kVs Mischventil (Primärseite)">
          <NumInput value={data.valveKvs} onChange={v => onUpdate({ valveKvs: v })} min={0.1} max={40} step={0.1} unit="m³/h" />
        </Field>
        <Field label="Laufzeit Stellmotor (0 → 100 %)">
          <NumInput value={data.actuatorTime} onChange={v => onUpdate({ actuatorTime: v })} min={0} max={900} step={10} unit="s" />
        </Field>
        <p className="text-xs text-gray-400">
          Beimischschaltung: Aus dem Hauptkreis wird nur so viel Vorlauf gezogen, wie zum
          Erreichen des Sollwerts nötig ist; der Rest kommt aus dem eigenen Rücklauf.
          Reicht der Primärvorlauf nicht, öffnet der Mischer ganz.
        </p>
      </Section>
      <Section title="Mischerkreispumpe">
        <Field label="Betriebsart">
          <select
            className="nodrag w-full border border-gray-300 rounded px-2 py-1 text-sm bg-white"
            value={data.pumpMode}
            onChange={e => onUpdate({ pumpMode: e.target.value })}
          >
            <option value="constant-pressure">Konstantdruck (Δp-c)</option>
            <option value="proportional-pressure">Proportionaldruck (Δp-v)</option>
            <option value="constant-flow">Konstanter Volumenstrom</option>
          </select>
        </Field>
        {data.pumpMode === 'constant-pressure' && (
          <Field label="Förderdruck">
            <NumInput value={paToMbar(data.pumpPressure)} onChange={v => onUpdate({ pumpPressure: mbarToPa(v) })} min={10} max={800} step={10} unit={MBAR} />
          </Field>
        )}
        {data.pumpMode === 'proportional-pressure' && (
          <Field label="Max. Förderhöhe">
            <NumInput value={data.pumpMaxHead} onChange={v => onUpdate({ pumpMaxHead: v })} min={0.5} max={10} step={0.5} unit="m" />
          </Field>
        )}
        {data.pumpMode !== 'constant-pressure' && (
          <Field label={data.pumpMode === 'constant-flow' ? 'Volumenstrom' : 'Auslegungsvolumenstrom'}>
            <NumInput value={data.pumpFlow} onChange={v => onUpdate({ pumpFlow: v })} min={0.05} max={10} step={0.05} unit="m³/h" />
          </Field>
        )}
      </Section>
      {hyd && (
        <Section title="Betriebspunkt">
          <div className="text-xs text-gray-600 space-y-0.5 tabular-nums">
            <div>Primärvorlauf {(sim?.primarySupplyTemp ?? hyd.primarySupplyTemp).toFixed(1)} °C → Mischvorlauf <span className="font-medium text-red-600">{(sim?.supplyTemp ?? hyd.supplyTemp).toFixed(1)} °C</span></div>
            <div>Rücklauf {(sim?.returnTemp ?? hyd.returnTemp).toFixed(1)} °C</div>
            <div>Primär {(sim?.primaryFlowM3h ?? hyd.primaryFlowM3h).toFixed(3)} m³/h · Sekundär {(sim?.secondaryFlowM3h ?? hyd.secondaryFlowM3h).toFixed(3)} m³/h</div>
            <div>Mischerstellung {((sim?.valvePos ?? hyd.valvePos) * 100).toFixed(0)} % · Leistung {((sim?.heatW ?? hyd.heatW) / 1000).toFixed(2)} kW</div>
            {hyd.valvePos > 0.999 && hyd.supplyTemp < hyd.targetTemp - 0.5 && (
              <div className="text-amber-700">Sollwert nicht erreichbar: Primärvorlauf zu kalt oder Mischventil zu klein.</div>
            )}
          </div>
        </Section>
      )}
    </>
  );
}

function PipePanel({ edgeId, data, onUpdate }: { edgeId: string; data: PipeData; onUpdate: (p: Partial<PipeData>) => void }) {
  const currentZeta = data.zetaValue ?? 0;
  const hyd = useHydraulics();
  const flowM3h = hyd && !hyd.error ? hyd.edgeFlows.get(edgeId) : undefined;
  return (
    <>
    <Section title="Rohr">
      <Field label="Innendurchmesser">
        <NumInput value={data.innerDiameter} onChange={v => onUpdate({ innerDiameter: v })} min={6} max={150} step={1} unit="mm" />
      </Field>
      <Field label="Länge (einfach)">
        <NumInput value={data.length} onChange={v => onUpdate({ length: v })} min={0.1} max={1000} step={0.5} unit="m" />
      </Field>
      <Field label="Zeta-Wert (ζ)">
        <div className="flex items-center gap-1">
          <NumInput value={currentZeta} onChange={v => onUpdate({ zetaValue: v })} min={0} max={100} step={0.1} />
          <span className="text-xs text-gray-400 shrink-0 w-8 text-right">{currentZeta.toFixed(2)}</span>
        </div>
      </Field>
      <div className="flex flex-wrap gap-1 mt-1.5">
        {ZETA_ADDABLES.map(tpl => (
          <button
            key={tpl.label}
            onClick={() => onUpdate({ zetaValue: addZetaTemplate(currentZeta, tpl.value) })}
            className="nodrag text-xs px-2 py-0.5 rounded border border-blue-300 text-blue-700 hover:bg-blue-50 active:bg-blue-100 transition-colors"
            title={`+${tpl.value}`}
          >
            +{tpl.label}
          </button>
        ))}
      </div>
      <p className="text-xs text-gray-400 pt-2">Berechnung mit doppelter Länge (VL + RL) · Druckabfall: Δp = λ(L/D) + ζ</p>
    </Section>
    <Section title="Strangregulierventil">
      <FittingEditor
        kind="balancing"
        value={data.balancingValve}
        onChange={v => onUpdate({ balancingValve: v })}
        flowM3h={flowM3h}
        hint="„⚙ Voreinstellungen auslegen“ stellt das Ventil so ein, dass der Strang die Summe der Auslegungsvolumenströme seiner Heizkörper erhält."
      />
    </Section>
    </>
  );
}

function TeePanel({ data, onUpdate }: { data: TeeData; onUpdate: (p: Record<string, unknown>) => void }) {
  const mode = data.pressureLossMode ?? 'zeta';
  const currentZeta = data.zetaValue ?? 0;
  const currentKvs = data.kvsJunction ?? 1.0;
  const currentStaticMbar = data.staticPressureLossPa ? data.staticPressureLossPa / 100 : 0;

  // Local state for the pair-to-kVs helper (Q + Δp → kVs)
  const [pairQ, setPairQ] = useState(0.5);   // m³/h
  const [pairDp, setPairDp] = useState(50);  // mBar

  const computedKvs = pairDp > 0 ? pairQ / Math.sqrt(pairDp / 1000) : 0;

  return (
    <>
      <Section title="Bezeichnung & Beschreibung">
        <Field label="Bezeichnung">
          <TextInput value={data.label} onChange={v => onUpdate({ label: v })} />
        </Field>
        <Field label="Beschreibung">
          <TextareaInput
            value={data.description || ''}
            onChange={v => onUpdate({ description: v || undefined })}
            placeholder="Optional: Beschreibung dieses T-Stücks"
          />
        </Field>
      </Section>
      <Section title="T-Stück / Junction">
        <Field label="Druckverlust-Modell">
          <select
            value={mode}
            onChange={e => onUpdate({ pressureLossMode: e.target.value })}
            className="nodrag w-full border border-gray-300 rounded px-2 py-1 text-sm"
          >
            <option value="zeta">Zeta-Wert (ζ)</option>
            <option value="kvs">kVs-Wert</option>
            <option value="static">Statisch (mBar)</option>
          </select>
        </Field>

        {mode === 'zeta' && (
          <>
            <Field label="Rohrdurchmesser (Anschluss)">
              <NumInput value={data.pipeInnerDiameterMm ?? 20} onChange={v => onUpdate({ pipeInnerDiameterMm: v })} min={5} max={200} step={1} unit="mm" />
            </Field>
            <Field label="Zeta-Wert (ζ)">
              <div className="flex items-center gap-1">
                <NumInput value={currentZeta} onChange={v => onUpdate({ zetaValue: v })} min={0} max={100} step={0.1} />
                <span className="text-xs text-gray-400 shrink-0 w-8 text-right">{currentZeta.toFixed(2)}</span>
              </div>
            </Field>
            <div className="flex flex-wrap gap-1 mt-1.5">
              {ZETA_ADDABLES.map(tpl => (
                <button
                  key={tpl.label}
                  onClick={() => onUpdate({ zetaValue: addZetaTemplate(currentZeta, tpl.value) })}
                  className="nodrag text-xs px-2 py-0.5 rounded border border-cyan-300 text-cyan-700 hover:bg-cyan-50 active:bg-cyan-100 transition-colors"
                  title={`+${tpl.value}`}
                >
                  +{tpl.label}
                </button>
              ))}
            </div>
            <p className="text-xs text-gray-400 pt-2">Lokaler Widerstandsbeiwert für Druckabfall-Berechnung</p>
          </>
        )}

        {mode === 'kvs' && (
          <>
            <Field label="kVs-Wert">
              <NumInput value={currentKvs} onChange={v => onUpdate({ kvsJunction: v })} min={0.01} max={100} step={0.1} unit="m³/h" />
            </Field>
            <p className="text-xs text-gray-400">Δp = (Q / kVs)² · 1 bar</p>
            <div className="mt-2 p-2 bg-gray-50 rounded border border-gray-200">
              <p className="text-xs font-medium text-gray-500 mb-1.5">Umrechnung aus Wertepaar</p>
              <Field label="Durchfluss">
                <NumInput value={pairQ} onChange={setPairQ} min={0.01} max={100} step={0.1} unit="m³/h" />
              </Field>
              <Field label="Druckverlust">
                <NumInput value={pairDp} onChange={setPairDp} min={1} max={5000} step={5} unit={MBAR} />
              </Field>
              <div className="flex items-center justify-between mt-1.5">
                <span className="text-xs text-gray-500">
                  kVs = {computedKvs > 0 ? computedKvs.toFixed(3) : '–'} m³/h
                </span>
                <button
                  onClick={() => { if (computedKvs > 0) onUpdate({ kvsJunction: Math.round(computedKvs * 1000) / 1000 }); }}
                  disabled={computedKvs <= 0}
                  className="nodrag text-xs px-2 py-0.5 rounded border border-blue-300 text-blue-700 hover:bg-blue-50 active:bg-blue-100 disabled:opacity-40 transition-colors"
                >
                  Übernehmen
                </button>
              </div>
            </div>
          </>
        )}

        {mode === 'static' && (
          <>
            <Field label="Druckverlust">
              <NumInput
                value={currentStaticMbar}
                onChange={v => onUpdate({ staticPressureLossPa: v * 100 })}
                min={0} max={5000} step={5} unit={MBAR}
              />
            </Field>
            <p className="text-xs text-gray-400">Konstanter Druckverlust, unabhängig vom Volumenstrom</p>
          </>
        )}
      </Section>
    </>
  );
}

// ── Main panel ──────────────────────────────────────────────────────────────

export function PropertiesPanel({ selectedNode, selectedEdge, onUpdateNode, onUpdateEdge, supplyTemp, outsideTemp, globalParams, allNodes = [] }: Props) {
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
            key={selectedNode.id}
            data={selectedNode.data as PumpData}
            onUpdate={p => onUpdateNode(selectedNode.id, p)}
          />
        )}
        {selectedNode?.type === 'radiator' && (
          <RadiatorPanel
            key={selectedNode.id}
            nodeId={selectedNode.id}
            data={selectedNode.data as RadiatorData}
            onUpdate={p => onUpdateNode(selectedNode.id, p)}
            supplyTemp={supplyTemp}
            outsideTemp={outsideTemp}
            globalParams={globalParams}
            allNodes={allNodes}
          />
        )}
        {selectedNode?.type === 'tee' && (
          <TeePanel
            key={selectedNode.id}
            data={selectedNode.data as TeeData}
            onUpdate={p => onUpdateNode(selectedNode.id, p)}
          />
        )}
        {selectedNode?.type === 'buffer' && (
          <BufferPanel
            key={selectedNode.id}
            data={selectedNode.data as BufferData}
            onUpdate={p => onUpdateNode(selectedNode.id, p)}
          />
        )}
        {selectedNode?.type === 'heat-generator' && (
          <HeatGeneratorPanel
            key={selectedNode.id}
            nodeId={selectedNode.id}
            data={selectedNode.data as HeatGeneratorData}
            onUpdate={p => onUpdateNode(selectedNode.id, p)}
            allNodes={allNodes}
          />
        )}
        {selectedNode?.type === 'flow-bypass' && (
          <FlowBypassPanel
            key={selectedNode.id}
            data={selectedNode.data as FlowBypassData}
            onUpdate={p => onUpdateNode(selectedNode.id, p)}
          />
        )}
        {selectedNode?.type === 'mixer' && (
          <MixerPanel
            key={selectedNode.id}
            nodeId={selectedNode.id}
            data={selectedNode.data as MixerData}
            onUpdate={p => onUpdateNode(selectedNode.id, p)}
          />
        )}
        {selectedEdge && (
          <PipePanel
            key={selectedEdge.id}
            edgeId={selectedEdge.id}
            data={selectedEdge.data as PipeData}
            onUpdate={p => onUpdateEdge(selectedEdge.id, p)}
          />
        )}
      </div>
    </aside>
  );
}
