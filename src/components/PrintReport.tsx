/**
 * Druckansicht „Nachweis hydraulischer Abgleich" (A4) – optional mit
 * Hydraulikschema auf einer eigenen Querformat-Seite. Gedruckt bzw. als PDF
 * gespeichert wird über den Druckdialog des Browsers.
 *
 * Die Ansicht liegt per Portal direkt unter <body>; die Druck-CSS
 * (`index.css`, `.print-root`) blendet beim Drucken alles andere aus.
 */
import { useMemo, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { HydraNode, PipeEdgeData, GlobalParams, ReportMeta } from '../types';
import { buildBalanceReport } from '../engine/balanceReport';
import { HydraulicSchematic, SchematicLegend } from './HydraulicSchematic';
import type { SimulationResult, EnergyBalance } from '../engine/simulation';
import { summarizeSimulation, simulationInputKey, simulationSeries, type Range } from '../engine/simulationSummary';
import { TimeChart, RoomDeviationChart, LegendKey, type TimeSeries } from './PrintCharts';
import { SERIES_COLORS } from './printChartColors';
import { ZoomPan } from './ZoomPan';

/** Ergebnis des letzten Simulationslaufs, wie es die App vorhält. */
export interface PrintSimulation {
  result: SimulationResult;
  balance: EnergyBalance | null;
  truncated: boolean;
  runAt: Date;
  /** `simulationInputKey` der Eingaben des Laufs. */
  inputKey: string;
}

interface Props {
  nodes: HydraNode[];
  edges: PipeEdgeData[];
  globalParams: GlobalParams;
  projectName: string;
  onUpdateMeta: (meta: ReportMeta) => void;
  onClose: () => void;
  /** Liegt eine Simulation vor, kann sie als Anhang mitgedruckt werden. */
  simulation?: PrintSimulation;
}

/** Zeile „Grundlage“, solange im Projekt keine eigene Herkunft der Heizlast eingetragen ist. */
const DEFAULT_HEAT_LOAD_BASIS =
  'Raumweise Heizlast aus Wärmeverlust × (Raumsolltemperatur − Außentemperatur), vereinfacht – keine Heizlastberechnung nach DIN EN 12831.';
/** Hinweis unter den Unterschriften, solange im Projekt kein eigener eingetragen ist. */
const DEFAULT_FOOTER_NOTE =
  'Angelehnt an die Inhalte des VdZ-Formulars „Bestätigung des hydraulischen Abgleichs“; kein offizielles Formular.';

/** Gedruckter Text mit Projektwert; „Standardtext“ (nur am Bildschirm) setzt ihn zurück. */
function EditableText({ value, fallback, onChange, title, placeholder, className = '' }: {
  value: string | undefined; fallback: string; onChange: (v: string | undefined) => void;
  title: string; placeholder: string; className?: string;
}) {
  return (
    <>
      <textarea rows={1}
        className={`field-sizing-content block w-full resize-none border-b border-dashed border-gray-300 bg-transparent outline-none ${className}`}
        value={value ?? fallback} onChange={e => onChange(e.target.value)} title={title} placeholder={placeholder} />
      {value != null && (
        <button type="button" className="no-print text-[9px] text-blue-700 underline" onClick={() => onChange(undefined)}>
          Standardtext
        </button>
      )}
    </>
  );
}

const fmt = (v: number | undefined, d = 1) => (v == null || !Number.isFinite(v) ? '—' : v.toFixed(d).replace('.', ','));

function Th({ children, right }: { children: ReactNode; right?: boolean }) {
  return <th className={`border border-gray-400 px-1.5 py-1 font-semibold bg-gray-100 ${right ? 'text-right' : 'text-left'}`}>{children}</th>;
}
function Td({ children, right, className = '' }: { children: ReactNode; right?: boolean; className?: string }) {
  return <td className={`border border-gray-300 px-1.5 py-0.5 align-top ${right ? 'text-right tabular-nums' : ''} ${className}`}>{children}</td>;
}

export function PrintReport({ nodes, edges, globalParams, projectName, onUpdateMeta, onClose, simulation }: Props) {
  const report = useMemo(() => buildBalanceReport(nodes, edges, globalParams), [nodes, edges, globalParams]);
  const meta = globalParams.reportMeta ?? {};
  const includeSchematic = meta.includeSchematic ?? true;
  const includeSimulation = !!simulation && simulation.result.length > 1 && (meta.includeSimulation ?? true);
  const today = new Date().toLocaleDateString('de-DE');
  const set = (p: Partial<ReportMeta>) => onUpdateMeta({ ...meta, ...p });
  const roomStatus = useMemo(
    () => new Map(report.emitters.map(r => [r.nodeId, { eq: r.equilibriumTemp, target: r.targetTemp }])),
    [report],
  );
  const warnings = report.rooms.flatMap(r => r.warnings.map(w => `${r.name}: ${w}`));

  return createPortal(
    <div className="print-root fixed inset-0 z-[1000] overflow-auto bg-gray-200 print:bg-white">
      {/* Bedienleiste (wird nicht gedruckt) */}
      <div className="no-print sticky top-0 z-10 flex flex-wrap items-center gap-3 bg-indigo-700 px-4 py-2 text-sm text-white shadow">
        <span className="font-semibold">🖨 Druckansicht – Nachweis hydraulischer Abgleich</span>
        <label className="flex items-center gap-1.5">
          <input type="checkbox" checked={includeSchematic} onChange={e => set({ includeSchematic: e.target.checked })} />
          Hydraulikschema mitdrucken
        </label>
        {simulation && simulation.result.length > 1 && (
          <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={includeSimulation} onChange={e => set({ includeSimulation: e.target.checked })} />
            Simulationsergebnisse mitdrucken
          </label>
        )}
        <button onClick={() => window.print()} className="ml-auto rounded bg-white px-3 py-1 font-semibold text-indigo-700 hover:bg-indigo-50">
          Drucken / als PDF speichern
        </button>
        <button onClick={onClose} className="rounded bg-indigo-500 px-3 py-1 hover:bg-indigo-400">Schließen</button>
      </div>

      <div className="print-page mx-auto my-4 bg-white p-[12mm] text-[10px] leading-snug text-black shadow print:m-0 print:p-0 print:shadow-none" style={{ width: '210mm' }}>
        {/* Kopf */}
        <div className="flex items-start justify-between border-b-2 border-black pb-2">
          <div>
            <h1 className="text-[16px] font-bold">Nachweis hydraulischer Abgleich</h1>
            <div className="text-[11px]">Berechnungsprotokoll – Projekt: <b>{projectName || '—'}</b></div>
          </div>
          <div className="text-right text-[9px] text-gray-600">erstellt mit HydrA-Sim<br />{today}</div>
        </div>

        <table className="mt-2 w-full border-collapse text-[10px]">
          <tbody>
            <tr>
              <Td className="w-[28%] font-semibold">Objekt / Adresse</Td>
              <Td>
                <input className="no-print-border w-full bg-transparent outline-none" value={meta.object ?? ''}
                  onChange={e => set({ object: e.target.value })} placeholder="Straße, Ort (wird mitgedruckt)" />
              </Td>
            </tr>
            <tr>
              <Td className="font-semibold">Bearbeiter / Fachbetrieb</Td>
              <Td>
                <input className="no-print-border w-full bg-transparent outline-none" value={meta.author ?? ''}
                  onChange={e => set({ author: e.target.value })} placeholder="Name, Firma" />
              </Td>
            </tr>
            <tr>
              <Td className="font-semibold">Grundlage</Td>
              <Td>
                <EditableText value={meta.heatLoadBasis} fallback={DEFAULT_HEAT_LOAD_BASIS}
                  onChange={v => set({ heatLoadBasis: v })}
                  title="Herkunft der Raumheizlast – wird mit dem Projekt gespeichert"
                  placeholder="z. B. Heizlastberechnung nach DIN EN 12831 vom …" />
                Rohrnetz berechnet. Ventilvoreinstellung für eine Regeldifferenz von {fmt(report.designDeviationK)} K.
              </Td>
            </tr>
          </tbody>
        </table>

        {report.error && <p className="mt-2 font-semibold text-red-700">Hydraulik-Fehler: {report.error}</p>}

        {/* Anlage */}
        <h2 className="mt-3 border-b border-gray-500 text-[12px] font-bold">1. Anlagendaten</h2>
        <table className="mt-1 w-full border-collapse">
          <tbody>
            <tr><Td className="w-[28%]">Norm-Außentemperatur</Td><Td right>{fmt(report.outsideTemp)} °C</Td>
              <Td className="w-[28%]">Vorlauftemperatur (Auslegung)</Td><Td right>{fmt(report.supplyTemp)} °C</Td></tr>
            <tr><Td>Rücklauftemperatur (berechnet)</Td><Td right>{fmt(report.returnTemp)} °C</Td>
              <Td>Gesamtvolumenstrom</Td><Td right>{fmt(report.totalFlowLh, 0)} l/h</Td></tr>
            <tr><Td>Summe Heizlast</Td><Td right>{fmt(report.totalHeatLoadW, 0)} W</Td>
              <Td>Summe Leistung (Abgleich)</Td><Td right>{fmt(report.totalHeatW, 0)} W</Td></tr>
            <tr><Td>Summe Normleistung Heizkörper</Td><Td right>{fmt(report.totalNominalW, 0)} W</Td>
              <Td>Fußbodenheizfläche</Td><Td right>{fmt(report.totalFloorAreaM2)} m²</Td></tr>
            {report.generator && (
              <tr><Td>Wärmeerzeuger</Td><Td>{report.generator.label}</Td>
                <Td>Nennleistung / Soll-VL</Td><Td right>{fmt(report.generator.maxPowerW / 1000)} kW / {fmt(report.generator.targetTemp)} °C</Td></tr>
            )}
          </tbody>
        </table>

        {/* Pumpe */}
        {report.pump && (
          <>
            <h2 className="mt-3 border-b border-gray-500 text-[12px] font-bold">2. Umwälzpumpe</h2>
            <table className="mt-1 w-full border-collapse">
              <tbody>
                <tr><Td className="w-[28%]">Pumpe</Td><Td>{report.pump.label}</Td>
                  <Td className="w-[28%]">Regelungsart</Td><Td>{report.pump.mode}</Td></tr>
                <tr><Td>Einstellung</Td><Td>{report.pump.setpoint}</Td>
                  <Td>Betriebspunkt</Td><Td right>{fmt(report.pump.flowLh, 0)} l/h · {fmt(report.pump.pressureMbar, 0)} mbar ({fmt(report.pump.pressureMbar / 98.1, 2)} m)</Td></tr>
              </tbody>
            </table>
          </>
        )}

        {/* Räume */}
        <h2 className="mt-3 border-b border-gray-500 text-[12px] font-bold">3. Räume, Heizflächen und Ventileinstellungen</h2>
        <table className="mt-1 w-full border-collapse text-[9px]">
          <thead>
            <tr>
              <Th>Raum</Th><Th right>T<sub>Soll</sub><br />°C</Th><Th right>Heizlast<br />W</Th><Th>Heizfläche</Th>
              <Th right>Norm-<br />leistung W</Th><Th right>Leistung<br />W</Th><Th>Ventil / Voreinstellung<br />Rücklaufverschraubung</Th>
              <Th right>Volumen-<br />strom l/h</Th><Th right>T<sub>VL</sub>/T<sub>RL</sub><br />°C</Th><Th right>Δp verf.<br />mbar</Th><Th right>T<sub>Raum</sub> Gl.<br />°C</Th>
            </tr>
          </thead>
          <tbody>
            {report.rooms.map(room => {
              const multi = room.emitters.length > 1;
              const warn = room.warnings.length > 0;
              const rows = room.emitters.map(r => (
                <tr key={r.nodeId} className="break-inside-avoid">
                  <Td className={multi ? 'pl-4' : ''}>
                    {!multi && r.circuit && <span className="text-gray-500">{r.circuit} › </span>}
                    {multi ? <>{r.circuit && <span className="text-gray-500">{r.circuit} › </span>}{r.label}</> : <b>{room.named ? `${room.name} – ${r.label}` : r.label}</b>}
                  </Td>
                  <Td right>{multi ? '' : fmt(r.targetTemp)}</Td>
                  <Td right className={multi ? 'text-gray-600' : ''}>{multi ? `Anteil ${fmt(r.heatShareW, 0)}` : fmt(r.heatLoadW, 0)}</Td>
                  <Td>{r.emitter}</Td>
                  <Td right>{r.nominalW != null ? fmt(r.nominalW, 0) : '—'}</Td>
                  <Td right className={!multi && r.heatW < r.heatLoadW * 0.95 ? 'font-semibold' : ''}>{fmt(r.heatW, 0)}</Td>
                  <Td>{r.valve}{r.lockshield && <><br /><span className="text-gray-700">RL: {r.lockshield}</span></>}</Td>
                  <Td right>{fmt(r.flowLh, 0)}</Td>
                  <Td right>{fmt(r.supplyTemp)} / {fmt(r.returnTemp)}</Td>
                  <Td right>{fmt(r.availableMbar, 0)}</Td>
                  <Td right className={warn ? 'font-semibold' : ''}>{multi ? '' : fmt(r.equilibriumTemp)}</Td>
                </tr>
              ));
              if (!multi) return rows;
              return [
                <tr key={room.key} className="break-inside-avoid bg-gray-50 font-semibold">
                  <Td>{room.name} <span className="font-normal text-gray-500">({room.emitters.length} Heizflächen)</span></Td>
                  <Td right>{fmt(room.targetTemp)}</Td>
                  <Td right>{fmt(room.heatLoadW, 0)}</Td>
                  <Td>{''}</Td>
                  <Td right>{''}</Td>
                  <Td right className={room.heatW < room.heatLoadW * 0.95 ? 'font-bold' : ''}>{fmt(room.heatW, 0)}</Td>
                  <Td>{''}</Td>
                  <Td right>{fmt(room.emitters.reduce((s, e) => s + e.flowLh, 0), 0)}</Td>
                  <Td right>{''}</Td>
                  <Td right>{''}</Td>
                  <Td right className={warn ? 'font-bold' : ''}>{fmt(room.equilibriumTemp)}</Td>
                </tr>,
                ...rows,
              ];
            })}
          </tbody>
          <tfoot>
            <tr className="font-semibold">
              <Td>Summe</Td><Td right>{''}</Td><Td right>{fmt(report.totalHeatLoadW, 0)}</Td><Td>{''}</Td>
              <Td right>{fmt(report.totalNominalW, 0)}</Td><Td right>{fmt(report.totalHeatW, 0)}</Td><Td>{''}</Td>
              <Td right>{fmt(report.totalFlowLh, 0)}</Td><Td right>{''}</Td><Td right>{''}</Td><Td right>{''}</Td>
            </tr>
          </tfoot>
        </table>
        <p className="mt-0.5 text-[8px] text-gray-600">
          Leistung, Volumenstrom und Δp im statischen Abgleich bei den eingegebenen Starttemperaturen der Räume.
          T<sub>Raum</sub> Gl. = Raumtemperatur, bei der Heizleistung und Wärmeverlust gleich sind.
        </p>

        {report.balancingValves.length > 0 && (
          <>
            <h2 className="mt-3 border-b border-gray-500 text-[12px] font-bold">4. Strangregulierventile</h2>
            <table className="mt-1 w-full border-collapse text-[9px]">
              <thead><tr><Th>Leitung</Th><Th>Ventil</Th><Th right>Einstellung</Th><Th right>kV m³/h</Th><Th right>Volumenstrom l/h</Th><Th right>Δp Ventil mbar</Th></tr></thead>
              <tbody>
                {report.balancingValves.map(b => (
                  <tr key={b.edgeId}><Td>{b.from} → {b.to}</Td><Td>{b.valve}</Td><Td right>{b.setting}</Td>
                    <Td right>{fmt(b.kv, 3)}</Td><Td right>{fmt(b.flowLh, 0)}</Td><Td right>{fmt(b.dpMbar, 1)}</Td></tr>
                ))}
              </tbody>
            </table>
          </>
        )}

        {report.mixers.length > 0 && (
          <>
            <h2 className="mt-3 border-b border-gray-500 text-[12px] font-bold">{report.balancingValves.length > 0 ? 5 : 4}. Mischerkreise</h2>
            <table className="mt-1 w-full border-collapse text-[9px]">
              <thead><tr><Th>Mischerkreis</Th><Th right>Soll-VL °C</Th><Th right>VL / RL °C</Th><Th right>Primär / Sekundär l/h</Th><Th right>Pumpe mbar</Th><Th right>Leistung W</Th></tr></thead>
              <tbody>
                {report.mixers.map(m => (
                  <tr key={m.label}><Td>{m.label}</Td><Td right>{fmt(m.targetTemp)}</Td><Td right>{fmt(m.supplyTemp)} / {fmt(m.returnTemp)}</Td>
                    <Td right>{fmt(m.primaryFlowLh, 0)} / {fmt(m.secondaryFlowLh, 0)}</Td><Td right>{fmt(m.pumpMbar, 0)}</Td><Td right>{fmt(m.heatW, 0)}</Td></tr>
                ))}
              </tbody>
            </table>
          </>
        )}

        {warnings.length > 0 && (
          <div className="mt-3 break-inside-avoid border border-gray-500 p-1.5">
            <b>Hinweise</b>
            <ul className="ml-4 list-disc">{warnings.map(w => <li key={w}>{w}</li>)}</ul>
          </div>
        )}

        <div className="mt-3 break-inside-avoid">
          <b>Bemerkungen</b>
          <textarea className="field-sizing-content mt-0.5 block min-h-[14mm] w-full resize-none border border-gray-300 p-1 text-[10px] outline-none print:resize-none print:border-gray-400"
            value={meta.notes ?? ''} onChange={e => set({ notes: e.target.value })}
            placeholder="z. B. eingestellte Pumpenstufe, Abweichungen, durchgeführte Arbeiten" />
        </div>

        <div className="mt-8 grid break-inside-avoid grid-cols-2 gap-10 text-[9px]">
          <div className="border-t border-black pt-0.5">Ort, Datum</div>
          <div className="border-t border-black pt-0.5">Unterschrift Fachbetrieb</div>
        </div>
        <div className="mt-3 text-[8px] text-gray-500">
          <EditableText value={meta.footerNote} fallback={DEFAULT_FOOTER_NOTE}
            onChange={v => set({ footerNote: v })}
            title="Hinweis am Ende des Berichts – wird mit dem Projekt gespeichert"
            placeholder="Hinweis am Ende des Berichts (leer: kein Hinweis)" />
        </div>
      </div>

      {includeSimulation && simulation && (
        <SimulationAppendix sim={simulation} nodes={nodes} edges={edges} globalParams={globalParams} projectName={projectName} />
      )}

      {includeSchematic && (
        <div className="print-landscape mx-auto my-4 bg-white p-[10mm] shadow print:m-0 print:p-0 print:shadow-none" style={{ width: '297mm' }}>
          <h2 className="mb-2 text-[13px] font-bold">Hydraulikschema – {projectName || 'Projekt'}</h2>
          <ZoomPan>
            <HydraulicSchematic nodes={nodes} edges={edges} hydraulics={report.hydraulics} roomStatus={roomStatus} />
          </ZoomPan>
          <SchematicLegend />
          <p className="mt-1 text-[8px] text-gray-600">
            Werte aus dem statischen Abgleich: Volumenstrom in l/h, Leistung, Rücklauftemperatur und verfügbarer
            Differenzdruck je Heizfläche; „Raum“ = Raumtemperatur, bei der Heizleistung und Wärmeverlust gleich sind.
          </p>
        </div>
      )}
    </div>,
    document.body,
  );
}

const kWh = (wh: number) => fmt(wh / 1000, 1);
/** „Ø (min … max)“ */
const rng = (r: Range, d = 1) => (Number.isFinite(r.avg) ? `${fmt(r.avg, d)} (${fmt(r.min, d)} … ${fmt(r.max, d)})` : '—');

/**
 * Anhang: Ergebnisse des letzten Simulationslaufs. Mittelwerte und Spannweiten
 * über die zweite Hälfte der Simulation, Energiemengen über den ganzen Lauf.
 */
function SimulationAppendix({ sim, nodes, edges, globalParams, projectName }: {
  sim: PrintSimulation; nodes: HydraNode[]; edges: PipeEdgeData[]; globalParams: GlobalParams; projectName: string;
}) {
  const s = useMemo(() => summarizeSimulation(sim.result, nodes, globalParams), [sim.result, nodes, globalParams]);
  const stale = useMemo(() => simulationInputKey(nodes, edges, globalParams) !== sim.inputKey, [nodes, edges, globalParams, sim.inputKey]);
  const b = sim.balance;
  const g = s.generator;
  const windowH = fmt(s.windowStartS / 3600, 1);
  const status = (avg: number, target: number) =>
    !Number.isFinite(avg) ? '' : avg < target - 0.5 ? 'zu kalt' : avg > target + 0.5 ? 'zu warm' : 'Soll';
  const pct = (part: number, whole: number) => (whole > 0.1 ? `${fmt((part / whole) * 100, 1)} %` : '');
  const roomIn = b ? b.radiatorHeatWh + b.externalHeatWh : 0;

  // Zeitreihen für die Diagramme (höchstens zwei Mischerkreise farbig)
  const ts = useMemo(() => simulationSeries(sim.result), [sim.result]);
  const mixersShown = ts.mixers.slice(0, SERIES_COLORS.mixers.length);
  const tempSeries: TimeSeries[] = [
    { name: ts.atGenerator ? 'Vorlauf Erzeuger' : 'Vorlauf Heizkreis', color: SERIES_COLORS.supply, values: ts.supply },
    { name: ts.atGenerator ? 'Rücklauf Erzeuger' : 'Rücklauf Heizkreis', color: SERIES_COLORS.return, values: ts.return },
    ...mixersShown.map((m, i) => ({ name: `Vorlauf ${m.label}`, color: SERIES_COLORS.mixers[i], values: m.supply })),
  ];
  const windowStartH = s.windowStartS / 3600;
  const secMix = s.mixers.length > 0 ? 3 : 0;
  const secBal = secMix ? 4 : 3;

  return (
    <div className="print-page mx-auto my-4 bg-white p-[12mm] text-[10px] leading-snug text-black shadow print:m-0 print:p-0 print:shadow-none"
      style={{ width: '210mm', breakBefore: 'page' }}>
      <div className="flex items-start justify-between border-b-2 border-black pb-2">
        <div>
          <h1 className="text-[14px] font-bold">Anhang: Ergebnisse der Simulation</h1>
          <div className="text-[11px]">Projekt: <b>{projectName || '—'}</b></div>
        </div>
        <div className="text-right text-[9px] text-gray-600">Simulation vom<br />{sim.runAt.toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })}</div>
      </div>

      <p className="mt-2">
        Zeitlicher Verlauf über {fmt(s.durationH, 1)} h bei konstant {fmt(s.outsideTemp)} °C Außentemperatur,
        Zeitschritt {fmt(s.timeStepS, 0)} s. Mittelwerte (Ø) und Spannweiten (min … max) gelten für die zweite
        Hälfte der Simulation (ab {windowH} h), damit das Aufheizen nach dem Start nicht eingeht; Energiemengen und
        Einschaltvorgänge für den ganzen Lauf.
      </p>
      {sim.truncated && (
        <p className="mt-1 font-semibold">Die Simulation wurde wegen der Schrittzahl vorzeitig beendet.</p>
      )}
      {stale && (
        <p className="mt-1 border border-black p-1 font-semibold">
          Achtung: Netz oder Parameter wurden nach dieser Simulation geändert – die Ergebnisse passen
          nicht mehr zum Nachweis. Bitte die Simulation neu starten.
        </p>
      )}

      <h2 className="mt-3 border-b border-gray-500 text-[12px] font-bold">A.1 {g ? 'Wärmeerzeuger' : 'Vorlauf und Rücklauf'}</h2>
      {g && (
        <>
          <table className="mt-1 w-full border-collapse">
            <tbody>
              <tr><Td className="w-[28%]">Wärmeerzeuger</Td><Td>{g.label}</Td>
                <Td className="w-[28%]">Erzeugte Wärme (ganzer Lauf)</Td><Td right>{kWh(g.generatedWh)} kWh</Td></tr>
              <tr><Td>Leistung Ø (min … max)</Td><Td right>{rng(g.powerW, 0)} W</Td>
                <Td>Einschaltvorgänge / Laufzeitanteil</Td><Td right>{g.starts} / {fmt(g.onFraction * 100, 0)} %</Td></tr>
              <tr><Td>Vorlauf Ø (min … max)</Td><Td right>{rng(g.supplyTemp)} °C</Td>
                <Td>Rücklauf Ø (min … max)</Td><Td right>{rng(g.returnTemp)} °C</Td></tr>
              <tr><Td>Volumenstrom Heizkreis Ø (min … max)</Td><Td right>{rng(s.flowLh, 0)} l/h</Td>
                <Td>{''}</Td><Td>{''}</Td></tr>
            </tbody>
          </table>
        </>
      )}
      <figure className="mt-2 break-inside-avoid">
        <figcaption className="flex flex-wrap items-center gap-x-4 text-[9px]">
          <b>Temperaturen in °C</b>
          {tempSeries.map(t => <LegendKey key={t.name} color={t.color}>{t.name}</LegendKey>)}
        </figcaption>
        <TimeChart hours={ts.hours} series={tempSeries} windowStartH={windowStartH} />
        {ts.mixers.length > mixersShown.length && (
          <p className="text-[8px] text-gray-600">Weitere Mischerkreise siehe Tabelle A.3.</p>
        )}
        {ts.powerKW && (
          <>
            <div className="mt-1 text-[9px]"><b>Leistung Wärmeerzeuger in kW</b></div>
            <TimeChart hours={ts.hours} series={[{ name: 'Leistung', color: SERIES_COLORS.power, values: ts.powerKW }]}
              windowStartH={windowStartH} height={90} zeroBased digits={1} />
          </>
        )}
        <p className="text-[8px] text-gray-600">
          Grau hinterlegt: Auswertezeitraum der Mittelwerte und Spannweiten.
          {mixersShown.length > 0 && ' Mischer-Vorlauf nur, solange der Mischerkreis durchströmt wird (sonst Lücke).'}
        </p>
      </figure>

      <h2 className="mt-3 border-b border-gray-500 text-[12px] font-bold">A.2 Räume</h2>
      <table className="mt-1 w-full border-collapse text-[9px]">
        <thead>
          <tr>
            <Th>Raum</Th><Th right>T<sub>Soll</sub><br />°C</Th><Th right>T<sub>Raum</sub> Ø (min … max)<br />°C</Th>
            <Th right>T<sub>Raum</sub> Ende<br />°C</Th><Th right>Wärmeverlust<br />bei T<sub>Soll</sub> W</Th>
            <Th right>Leistung Ø<br />an Raum W</Th><Th right>Ventilhub Ø<br />%</Th><Th>Bewertung</Th>
          </tr>
        </thead>
        <tbody>
          {s.rooms.map(r => {
            const st = status(r.temp.avg, r.targetTemp);
            return (
              <tr key={r.key} className="break-inside-avoid">
                <Td>{r.name}{r.emitters > 1 && <span className="text-gray-500"> ({r.emitters} Heizflächen)</span>}</Td>
                <Td right>{fmt(r.targetTemp)}</Td>
                <Td right className={st && st !== 'Soll' ? 'font-semibold' : ''}>{rng(r.temp)}</Td>
                <Td right>{fmt(r.endTemp)}</Td>
                <Td right>{fmt(r.heatLoadW, 0)}</Td>
                <Td right>{fmt(r.avgHeatW, 0)}</Td>
                <Td right>{fmt(r.avgValvePos * 100, 0)}</Td>
                <Td className={st && st !== 'Soll' ? 'font-semibold' : ''}>{st}</Td>
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr className="font-semibold">
            <Td>Summe</Td><Td right>{''}</Td><Td right>{''}</Td><Td right>{''}</Td>
            <Td right>{fmt(s.rooms.reduce((t, r) => t + r.heatLoadW, 0), 0)}</Td>
            <Td right>{fmt(s.rooms.reduce((t, r) => t + r.avgHeatW, 0), 0)}</Td>
            <Td right>{''}</Td><Td>{''}</Td>
          </tr>
        </tfoot>
      </table>
      <p className="mt-0.5 text-[8px] text-gray-600">
        Bewertung nach der mittleren Raumtemperatur: „zu kalt“/„zu warm“ bei mehr als 0,5 K Abweichung vom Sollwert.
        Wärmeverlust = Wärmeverlustkoeffizient × (T<sub>Soll</sub> − T<sub>außen</sub>).
      </p>
      <figure className="mt-2 break-inside-avoid">
        <figcaption className="flex flex-wrap items-center gap-x-4 text-[9px]">
          <b>Abweichung vom Sollwert</b>
          <LegendKey color={SERIES_COLORS.cold} dot>zu kalt (unter −0,5 K)</LegendKey>
          <LegendKey color={SERIES_COLORS.ok} dot>im Toleranzband ±0,5 K</LegendKey>
          <LegendKey color={SERIES_COLORS.warm} dot>zu warm (über +0,5 K)</LegendKey>
        </figcaption>
        <RoomDeviationChart rooms={s.rooms} />
        <p className="text-[8px] text-gray-600">Punkt: Mittelwert, Balken: Spannweite im Auswertezeitraum; graues Band: Toleranz ±0,5 K.</p>
      </figure>

      {s.mixers.length > 0 && (
        <>
          <h2 className="mt-3 border-b border-gray-500 text-[12px] font-bold">A.{secMix} Mischerkreise</h2>
          <table className="mt-1 w-full border-collapse text-[9px]">
            <thead><tr><Th>Mischerkreis</Th><Th right>Soll-VL °C</Th><Th right>VL Ø (min … max) °C</Th><Th right>Volumenstrom Ø l/h</Th><Th right>Leistung Ø W</Th></tr></thead>
            <tbody>
              {s.mixers.map(m => (
                <tr key={m.nodeId}><Td>{m.label}</Td><Td right>{fmt(m.targetTemp)}</Td><Td right>{rng(m.supplyTemp)}</Td>
                  <Td right>{fmt(m.avgSecondaryFlowLh, 0)}</Td><Td right>{fmt(m.avgHeatW, 0)}</Td></tr>
              ))}
            </tbody>
          </table>
          <p className="mt-0.5 text-[8px] text-gray-600">Vorlauf nur über die Zeit, in der der Mischerkreis durchströmt wird.</p>
        </>
      )}

      {b && (
        <>
          <h2 className="mt-3 break-after-avoid border-b border-gray-500 text-[12px] font-bold">
            A.{secBal} Energiebilanz (ganzer Lauf)
          </h2>
          <div className="mt-1 grid break-inside-avoid grid-cols-2 items-start gap-3 text-[9px]">
            <table className="w-full border-collapse">
              <thead><tr><Th>Wasserseite</Th><Th right>kWh</Th><Th right>Anteil</Th></tr></thead>
              <tbody>
                <tr className="font-semibold"><Td>Erzeugte Wärme</Td><Td right>{kWh(b.generatorHeatWh)}</Td><Td right>100 %</Td></tr>
                <tr><Td className="pl-3">an die Heizflächen</Td><Td right>{kWh(b.radiatorHeatWh)}</Td><Td right>{pct(b.radiatorHeatWh, b.generatorHeatWh)}</Td></tr>
                {Math.abs(b.bufferLossWh) > 1 && <tr><Td className="pl-3">Wärmeverlust Puffer</Td><Td right>{kWh(b.bufferLossWh)}</Td><Td right>{pct(b.bufferLossWh, b.generatorHeatWh)}</Td></tr>}
                {Math.abs(b.bufferStorageWh) > 1 && <tr><Td className="pl-3">im Puffer gespeichert</Td><Td right>{kWh(b.bufferStorageWh)}</Td><Td right>{pct(b.bufferStorageWh, b.generatorHeatWh)}</Td></tr>}
                {Math.abs(b.defrostExtractWh ?? 0) > 1 && <tr><Td className="pl-3">beim Abtauen entzogen</Td><Td right>{kWh(b.defrostExtractWh)}</Td><Td right>{pct(b.defrostExtractWh, b.generatorHeatWh)}</Td></tr>}
                <tr><Td className="pl-3 text-gray-600">Rest (Rechengenauigkeit)</Td><Td right>{kWh(b.waterSideResidualWh)}</Td><Td right>{pct(b.waterSideResidualWh, b.generatorHeatWh)}</Td></tr>
              </tbody>
            </table>
            <table className="w-full border-collapse">
              <thead><tr><Th>Raumseite</Th><Th right>kWh</Th><Th right>Anteil</Th></tr></thead>
              <tbody>
                <tr className="font-semibold"><Td>Heizflächen{Math.abs(b.externalHeatWh) > 1 ? ' + Fremdwärme' : ''}</Td><Td right>{kWh(roomIn)}</Td><Td right>100 %</Td></tr>
                <tr><Td className="pl-3">Wärmeverlust der Räume</Td><Td right>{kWh(b.envelopeLossWh)}</Td><Td right>{pct(b.envelopeLossWh, roomIn)}</Td></tr>
                {Math.abs(b.roomStorageWh) > 1 && <tr><Td className="pl-3">in den Räumen gespeichert</Td><Td right>{kWh(b.roomStorageWh)}</Td><Td right>{pct(b.roomStorageWh, roomIn)}</Td></tr>}
                {Math.abs(b.pipeStorageWh) > 1 && <tr><Td className="pl-3">im Rohrwasser gespeichert</Td><Td right>{kWh(b.pipeStorageWh)}</Td><Td right>{pct(b.pipeStorageWh, roomIn)}</Td></tr>}
                {Math.abs(b.screedStorageWh ?? 0) > 1 && <tr><Td className="pl-3">im Estrich gespeichert</Td><Td right>{kWh(b.screedStorageWh)}</Td><Td right>{pct(b.screedStorageWh, roomIn)}</Td></tr>}
                <tr><Td className="pl-3 text-gray-600">Rest (Rechengenauigkeit)</Td><Td right>{kWh(b.roomSideResidualWh)}</Td><Td right>{pct(b.roomSideResidualWh, roomIn)}</Td></tr>
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
