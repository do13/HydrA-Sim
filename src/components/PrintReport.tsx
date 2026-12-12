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

interface Props {
  nodes: HydraNode[];
  edges: PipeEdgeData[];
  globalParams: GlobalParams;
  projectName: string;
  onUpdateMeta: (meta: ReportMeta) => void;
  onClose: () => void;
}

const fmt = (v: number | undefined, d = 1) => (v == null || !Number.isFinite(v) ? '—' : v.toFixed(d).replace('.', ','));

function Th({ children, right }: { children: ReactNode; right?: boolean }) {
  return <th className={`border border-gray-400 px-1.5 py-1 font-semibold bg-gray-100 ${right ? 'text-right' : 'text-left'}`}>{children}</th>;
}
function Td({ children, right, className = '' }: { children: ReactNode; right?: boolean; className?: string }) {
  return <td className={`border border-gray-300 px-1.5 py-0.5 align-top ${right ? 'text-right tabular-nums' : ''} ${className}`}>{children}</td>;
}

export function PrintReport({ nodes, edges, globalParams, projectName, onUpdateMeta, onClose }: Props) {
  const report = useMemo(() => buildBalanceReport(nodes, edges, globalParams), [nodes, edges, globalParams]);
  const meta = globalParams.reportMeta ?? {};
  const includeSchematic = meta.includeSchematic ?? true;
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
                Raumweise Heizlast aus Wärmeverlust × (T<sub>Soll</sub> − T<sub>außen</sub>), vereinfacht – keine
                Heizlastberechnung nach DIN EN 12831. Rohrnetz berechnet. Ventilvoreinstellung für eine
                Regeldifferenz von {fmt(report.designDeviationK)} K.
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
          <textarea className="mt-0.5 block min-h-[14mm] w-full resize-y border border-gray-300 p-1 text-[10px] outline-none print:resize-none print:border-gray-400"
            value={meta.notes ?? ''} onChange={e => set({ notes: e.target.value })}
            placeholder="z. B. eingestellte Pumpenstufe, Abweichungen, durchgeführte Arbeiten" />
        </div>

        <div className="mt-8 grid break-inside-avoid grid-cols-2 gap-10 text-[9px]">
          <div className="border-t border-black pt-0.5">Ort, Datum</div>
          <div className="border-t border-black pt-0.5">Unterschrift Fachbetrieb</div>
        </div>
        <p className="mt-3 text-[8px] text-gray-500">
          Angelehnt an die Inhalte des VdZ-Formulars „Bestätigung des hydraulischen Abgleichs“; kein offizielles Formular.
        </p>
      </div>

      {includeSchematic && (
        <div className="print-landscape mx-auto my-4 bg-white p-[10mm] shadow print:m-0 print:p-0 print:shadow-none" style={{ width: '297mm' }}>
          <h2 className="mb-2 text-[13px] font-bold">Hydraulikschema – {projectName || 'Projekt'}</h2>
          <HydraulicSchematic nodes={nodes} edges={edges} hydraulics={report.hydraulics} roomStatus={roomStatus} />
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
