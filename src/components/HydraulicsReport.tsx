import { memo } from 'react';
import type { HydraulicResult } from '../engine/hydraulics';
import type { HydraNode, RadiatorData, SourceData, BufferData, BufferSourceData, TeeData, GlobalParams } from '../types';
import { paToMbar, formatPressure } from '../utils/units';
import { radiatorEquilibriumTemp, radiatorValveKv } from '../engine/hydraulics';

interface Props {
  hydraulicResult: HydraulicResult;
  nodes: HydraNode[];
  globalParams: GlobalParams;
  onClose: () => void;
}

export const HydraulicsReport = memo(function HydraulicsReport({
  hydraulicResult, nodes, globalParams, onClose,
}: Props) {
  const { radiatorFlows, totalFlowM3h, pumpPressurePa, nodeReturnTemps, nodePressures, junctionPressureLosses } = hydraulicResult;
  const supplyTemp =
    hydraulicResult.supplyTempUsed
    ?? (nodes.find(n => n.type === 'buffer')?.data as BufferData | undefined)?.bufferInitTemp
    ?? (nodes.find(n => n.type === 'buffer-source')?.data as BufferSourceData | undefined)?.bufferInitTemp
    ?? (nodes.find(n => n.type === 'source')?.data as SourceData | undefined)?.supplyTemp
    ?? globalParams.designSupplyTemp ?? 70;

  const driverNode = nodes.find(n => n.type === 'pump' || n.type === 'heat-generator');
  const networkReturnTemp = driverNode ? (nodeReturnTemps.get(driverNode.id) ?? null) : null;

  const totalNominalW = radiatorFlows.reduce((s, r) => {
    const d = nodes.find(n => n.id === r.nodeId)?.data as RadiatorData | undefined;
    return s + (d?.nominalPower ?? 0);
  }, 0);
  const totalCalcW = radiatorFlows.reduce((s, r) => s + (r.heatW ?? 0), 0);

  // Junctions with non-trivial pressure data
  const junctionNodes = nodes.filter(n => n.type === 'tee' && nodePressures.has(n.id));

  return (
    <div className="border-t border-gray-200 bg-white shrink-0 flex flex-col" style={{ maxHeight: 320 }}>
      {/* Header bar */}
      <div className="flex items-center gap-3 px-4 py-1.5 bg-indigo-50 border-b border-indigo-100 shrink-0">
        <span className="text-sm font-semibold text-indigo-800">Hydraulischer Abgleich (statisch)</span>
        <span className="text-xs text-indigo-700">VL: {supplyTemp.toFixed(1)} °C</span>
        {networkReturnTemp != null && (
          <span className="text-xs text-indigo-700">RL: {networkReturnTemp.toFixed(1)} °C</span>
        )}
        <span className="text-xs text-indigo-700">Pumpe: {formatPressure(pumpPressurePa)}</span>
        <span className="text-xs text-indigo-700">Gesamt: {totalFlowM3h.toFixed(3)} m³/h</span>
        <span className="text-xs text-indigo-700">Leistung: {(totalCalcW / 1000).toFixed(2)} kW</span>
        <button onClick={onClose} className="ml-auto text-gray-400 hover:text-gray-600 text-sm leading-none">✕</button>
      </div>

      <div className="overflow-auto flex-1">
        {/* Radiator table */}
        <table className="w-full text-xs border-collapse">
          <thead className="sticky top-0 bg-gray-50 z-10">
            <tr className="text-gray-500 text-left">
              <th className="px-3 py-1.5 font-medium border-b border-gray-200">Heizfläche</th>
              <th className="px-3 py-1.5 font-medium border-b border-gray-200">Ventil<br/><span className="font-normal text-gray-400">Typ/Voreinst.</span></th>
              <th className="px-3 py-1.5 font-medium border-b border-gray-200 text-right">kV<br/><span className="font-normal text-gray-400">m³/h</span></th>
              <th className="px-3 py-1.5 font-medium border-b border-gray-200 text-right">Volumenstrom<br/><span className="font-normal text-gray-400">m³/h</span></th>
              <th className="px-3 py-1.5 font-medium border-b border-gray-200 text-right">Normleistung<br/><span className="font-normal text-gray-400">W</span></th>
              <th className="px-3 py-1.5 font-medium border-b border-gray-200 text-right">Leistung<br/><span className="font-normal text-gray-400">W</span></th>
              <th className="px-3 py-1.5 font-medium border-b border-gray-200 text-right">T_RL<br/><span className="font-normal text-gray-400">°C</span></th>
              <th className="px-3 py-1.5 font-medium border-b border-gray-200 text-right">T_Raum<br/><span className="font-normal text-gray-400">°C</span></th>
              <th
                className="px-3 py-1.5 font-medium border-b border-gray-200 text-right"
                title="Raumtemperatur, bei der Heizleistung und Wärmeverlust gleich groß sind – mit der Ventilstellung, die sich bei dieser Temperatur einstellt"
              >
                T_Gleichgew.<br/><span className="font-normal text-gray-400">°C</span>
              </th>
              <th className="px-3 py-1.5 font-medium border-b border-gray-200 text-right">Δp<br/><span className="font-normal text-gray-400">mBar</span></th>
            </tr>
          </thead>
          <tbody>
            {radiatorFlows.map(r => {
              const node = nodes.find(n => n.id === r.nodeId);
              const d = node?.data as RadiatorData | undefined;
              if (!d) return null;
              // Gleichgewichtstemperatur mit Ventilstellung: das Ventil öffnet,
              // wenn der Raum kälter wird – deshalb auch bei statisch 0 W gültig.
              const tEq = d.roomHeatLoss > 0 && r.availablePressurePa > 0
                ? radiatorEquilibriumTemp(d, supplyTemp, r.availablePressurePa, globalParams.outsideTemp, d.roomHeatLoss)
                : null;
              // Wirksamer kV-Wert bei der Raumtemperatur dieses Abgleichs
              const valveKv = radiatorValveKv(d, d.roomStartTemp);
              return (
                <tr key={r.nodeId} className="border-t border-gray-100 hover:bg-gray-50">
                  <td className="px-3 py-1 font-medium text-gray-700">{d.label}</td>
                  <td className="px-3 py-1 text-gray-500">
                    {d.valveType ? `${d.valveType} / ${d.valvePreset ?? '–'}` : '— (Altdaten)'}
                  </td>
                  <td className="px-3 py-1 text-right tabular-nums text-gray-600">{valveKv.toFixed(3)}</td>
                  <td className="px-3 py-1 text-right tabular-nums">{r.flowM3h.toFixed(3)}</td>
                  <td className="px-3 py-1 text-right tabular-nums text-gray-500">{d.nominalPower}</td>
                  <td className="px-3 py-1 text-right tabular-nums font-medium">{r.heatW != null ? Math.round(r.heatW) : '—'}</td>
                  <td className="px-3 py-1 text-right tabular-nums">{r.returnTemp != null ? r.returnTemp.toFixed(1) : '—'}</td>
                  <td className="px-3 py-1 text-right tabular-nums text-gray-500">{d.roomStartTemp.toFixed(1)}</td>
                  <td className={`px-3 py-1 text-right tabular-nums ${tEq != null && tEq < d.targetTemp - 0.5 ? 'text-blue-600' : tEq != null && tEq > d.targetTemp + 0.5 ? 'text-red-500' : 'text-green-600'}`}>
                    {tEq != null ? tEq.toFixed(1) : '—'}
                  </td>
                  <td className="px-3 py-1 text-right tabular-nums">{paToMbar(r.availablePressurePa).toFixed(1)}</td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-gray-300 bg-gray-50 font-semibold text-gray-700">
              <td className="px-3 py-1.5">Gesamt</td>
              <td className="px-3 py-1.5 text-gray-400">—</td>
              <td className="px-3 py-1.5 text-right tabular-nums text-gray-400">—</td>
              <td className="px-3 py-1.5 text-right tabular-nums">{totalFlowM3h.toFixed(3)}</td>
              <td className="px-3 py-1.5 text-right tabular-nums">{totalNominalW}</td>
              <td className="px-3 py-1.5 text-right tabular-nums">{Math.round(totalCalcW)}</td>
              <td className="px-3 py-1.5 text-right tabular-nums text-gray-400">
                {networkReturnTemp != null ? networkReturnTemp.toFixed(1) : '—'}
              </td>
              <td className="px-3 py-1.5" colSpan={4}></td>
            </tr>
          </tfoot>
        </table>

        {/* Junction table — only shown when junctions are in the solved network */}
        {junctionNodes.length > 0 && (
          <>
            <div className="px-3 pt-2 pb-1 text-xs font-bold text-gray-500 uppercase tracking-wider border-t border-gray-200 bg-gray-50">
              Junctions / Verteiler
            </div>
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="text-gray-500 text-left bg-gray-50">
                  <th className="px-3 py-1 font-medium border-b border-gray-200">Bezeichnung</th>
                  <th className="px-3 py-1 font-medium border-b border-gray-200">Modell</th>
                  <th className="px-3 py-1 font-medium border-b border-gray-200 text-right">Δp Junction<br/><span className="font-normal text-gray-400">mBar</span></th>
                  <th className="px-3 py-1 font-medium border-b border-gray-200 text-right">Δp verfügbar<br/><span className="font-normal text-gray-400">mBar</span></th>
                </tr>
              </thead>
              <tbody>
                {junctionNodes.map(n => {
                  const d = n.data as TeeData;
                  const avail = nodePressures.get(n.id) ?? 0;
                  const loss = junctionPressureLosses.get(n.id) ?? 0;
                  const modeLabel = d.pressureLossMode === 'kvs' ? 'kVs' : d.pressureLossMode === 'static' ? 'Statisch' : 'Zeta';
                  return (
                    <tr key={n.id} className="border-t border-gray-100 hover:bg-gray-50">
                      <td className="px-3 py-1 font-medium text-gray-700">{d.label}</td>
                      <td className="px-3 py-1 text-gray-500">{modeLabel}</td>
                      <td className={`px-3 py-1 text-right tabular-nums ${loss > 0 ? 'text-purple-600 font-medium' : 'text-gray-400'}`}>
                        {loss > 0 ? paToMbar(loss).toFixed(1) : '—'}
                      </td>
                      <td className="px-3 py-1 text-right tabular-nums text-gray-600">{paToMbar(avail).toFixed(1)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </>
        )}
      </div>
    </div>
  );
});
