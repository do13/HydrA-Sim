import { memo } from 'react';
import type { HydraulicResult } from '../engine/hydraulics';
import type { HydraNode, RadiatorData, SourceData, BufferData, TeeData, GlobalParams, MixerData, PipeData, PipeEdgeData } from '../types';
import { isFloorHeating, floorPartOf } from '../engine/floorHeating';
import { paToMbar, formatPressure } from '../utils/units';
import { radiatorValveKv } from '../engine/hydraulics';
import { groupRooms, roomDataOf, roomEquilibriumTemp } from '../engine/rooms';
import { getFitting, fittingKv, fittingMaxSetting, formatFittingSetting } from '../utils/fittings';
import { designStateRoomTemps } from '../engine/valveDesign';
import { formatValveSetting, getValveInsert } from '../utils/valveInserts';

interface Props {
  hydraulicResult: HydraulicResult;
  nodes: HydraNode[];
  /** Rohre – für die Strangregulierventile (optional). */
  edges?: PipeEdgeData[];
  globalParams: GlobalParams;
  onClose: () => void;
}

export const HydraulicsReport = memo(function HydraulicsReport({
  hydraulicResult, nodes, edges, globalParams, onClose,
}: Props) {
  // Strangregulierventile im Netz
  const balancingValves = (edges ?? []).flatMap(e => {
    const pd = e.data as PipeData | undefined;
    const f = getFitting(pd?.balancingValve?.type);
    if (!pd || !f) return [];
    const setting = pd.balancingValve?.setting ?? fittingMaxSetting(f);
    const kv = fittingKv(f, setting);
    const flow = hydraulicResult.edgeFlows.get(e.id) ?? 0;
    const label = (id: string) => (nodes.find(n => n.id === id)?.data as { label?: string } | undefined)?.label ?? id;
    return [{ id: e.id, name: f.name, setting, kv, flow, dpPa: 1e5 * (flow / kv) ** 2, from: label(e.source), to: label(e.target) }];
  });
  const { totalFlowM3h, pumpPressurePa, nodeReturnTemps, nodePressures, junctionPressureLosses } = hydraulicResult;
  // Nur Heizflächen (Mischer-Primärzweige und Überströmventile stehen nicht in der Tabelle)
  const radiatorFlows = hydraulicResult.radiatorFlows.filter(r => nodes.find(n => n.id === r.nodeId)?.type === 'radiator');
  const mixers = hydraulicResult.mixers ?? [];
  // Raumtemperaturen des statischen Abgleichs (Auslegungszustand)
  const balanceTemps = designStateRoomTemps(nodes, globalParams);
  const supplyTemp =
    hydraulicResult.supplyTempUsed
    ?? (nodes.find(n => n.type === 'buffer')?.data as BufferData | undefined)?.bufferInitTemp
    ?? (nodes.find(n => n.type === 'source')?.data as SourceData | undefined)?.supplyTemp
    ?? globalParams.designSupplyTemp ?? 70;

  const driverNode = nodes.find(n => n.type === 'pump' || n.type === 'heat-generator');
  const networkReturnTemp = driverNode ? (nodeReturnTemps.get(driverNode.id) ?? null) : null;

  const totalNominalW = radiatorFlows.reduce((s, r) => {
    const d = nodes.find(n => n.id === r.nodeId)?.data as RadiatorData | undefined;
    return s + (d && !isFloorHeating(d) ? d.nominalPower ?? 0 : 0);
  }, 0);
  // Fußbodenflächen haben keine Normleistung (75/65/20 °C) – sie werden als
  // Fläche ausgewiesen (eigenständige FBH und Rücklauf-FBH hinter Heizkörpern).
  const totalFloorAreaM2 = radiatorFlows.reduce((s, r) => {
    const d = nodes.find(n => n.id === r.nodeId)?.data as RadiatorData | undefined;
    const f = d ? floorPartOf(d) : undefined;
    return s + (f ? f.floorArea ?? 0 : 0);
  }, 0);
  const totalCalcW = radiatorFlows.reduce((s, r) => s + (r.heatW ?? 0), 0);
  const hasMixers = mixers.length > 0;

  // Gleichgewichtstemperatur je Raum (alle Heizflächen eines Raums zusammen),
  // mit Ventilstellung: das Ventil öffnet, wenn der Raum kälter wird.
  const roomIndex = groupRooms(nodes);
  const roomEq = new Map<string, number>();
  for (const room of roomIndex.rooms) {
    const members = room.memberIds.flatMap(id => {
      const rf = radiatorFlows.find(x => x.nodeId === id);
      const data = nodes.find(n => n.id === id)?.data as RadiatorData | undefined;
      return rf && data && !data.disabled && rf.availablePressurePa > 0
        ? [{ data: { ...data, ...roomDataOf(roomIndex, id, data) }, supplyTemp: rf.supplyTemp ?? supplyTemp, availablePressurePa: rf.availablePressurePa }]
        : [];
    });
    if (members.length === 0 || !(room.lead.roomHeatLoss > 0)) continue;
    const eq = roomEquilibriumTemp(members, globalParams.outsideTemp, room.lead.roomHeatLoss);
    for (const id of room.memberIds) roomEq.set(id, eq);
  }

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
              {hasMixers && <th className="px-3 py-1.5 font-medium border-b border-gray-200 text-right">T_VL<br/><span className="font-normal text-gray-400">°C</span></th>}
              <th className="px-3 py-1.5 font-medium border-b border-gray-200 text-right">Normleistung<br/><span className="font-normal text-gray-400">W / Fläche</span></th>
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
              const supplyHere = r.supplyTemp ?? supplyTemp;
              const tEq = roomEq.get(r.nodeId) ?? null;
              const room = roomIndex.roomOf.get(r.nodeId);
              const multiRoom = room && room.memberIds.length > 1 ? room : undefined;
              // Wirksamer kV-Wert bei der Raumtemperatur dieses Abgleichs
              const tRoom = balanceTemps.get(r.nodeId) ?? d.roomStartTemp;
              const valveKv = radiatorValveKv(d, tRoom);
              return (
                <tr key={r.nodeId} className="border-t border-gray-100 hover:bg-gray-50">
                  <td className="px-3 py-1 font-medium text-gray-700">
                    {r.circuitId && <span className="text-violet-500" title="hinter einem Mischerkreis">↳ </span>}
                    {d.label}
                    {room?.named && (
                      <span className="block text-[10px] font-normal text-gray-400" title={multiRoom ? 'Heizflächen dieses Raums teilen sich Raumtemperatur und Heizlast' : undefined}>
                        Raum {room.name}{multiRoom ? ` · ${multiRoom.memberIds.length} Heizflächen` : ''}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-1 text-gray-500">
                    {d.valveType ? `${d.valveType} / ${getValveInsert(d.valveType) ? formatValveSetting(getValveInsert(d.valveType)!, d.valvePreset, d.valveFlowSettingLpm) : (d.valvePreset ?? '–')}` : '— (Altdaten)'}
                    {getFitting(d.lockshield?.type) && (
                      <span className="block text-[10px] text-gray-400">
                        RL {getFitting(d.lockshield?.type)!.name} / {formatFittingSetting(d.lockshield?.setting ?? fittingMaxSetting(getFitting(d.lockshield?.type)!))}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-1 text-right tabular-nums text-gray-600">{valveKv.toFixed(3)}</td>
                  <td className="px-3 py-1 text-right tabular-nums">{r.flowM3h.toFixed(3)}</td>
                  {hasMixers && <td className="px-3 py-1 text-right tabular-nums text-gray-500">{supplyHere.toFixed(1)}</td>}
                  <td className="px-3 py-1 text-right tabular-nums text-gray-500">
                    {isFloorHeating(d) ? `FBH ${d.floorArea ?? 15} m²` : Math.round(d.nominalPower)}
                    {!isFloorHeating(d) && d.returnFloor && ` + FBH ${d.returnFloor.floorArea ?? 0} m²`}
                    {r.rtbPos != null && <span className="text-gray-400" title="Stellung Rücklauftemperaturbegrenzer"> RTB {Math.round(r.rtbPos * 100)} %</span>}
                    {r.surfaceTemp != null && (
                      <span className={r.surfaceTemp > 29 ? 'text-red-600' : 'text-gray-400'} title="Oberflächentemperatur">
                        {' '}({r.surfaceTemp.toFixed(1)} °C)
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-1 text-right tabular-nums font-medium">
                    {r.heatW != null ? Math.round(r.heatW) : '—'}
                    {r.heatW != null && r.radiatorHeatW != null && (
                      <div className="text-[10px] font-normal text-gray-400 whitespace-nowrap" title="Anteil Heizkörper / Rücklauf-Fußbodenheizung">
                        HK {Math.round(r.radiatorHeatW)} · FBH {Math.round(r.heatW - r.radiatorHeatW)}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-1 text-right tabular-nums">{r.returnTemp != null ? r.returnTemp.toFixed(1) : '—'}</td>
                  <td className="px-3 py-1 text-right tabular-nums text-gray-500">{tRoom.toFixed(1)}</td>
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
              <td className="px-3 py-1.5" title={hasMixers ? 'Volumenstrom der Hauptpumpe; die Kreise hinter dem Mischer werden von der Mischerpumpe versorgt' : undefined}>
                {hasMixers ? 'Gesamt (Hauptkreis)' : 'Gesamt'}
              </td>
              <td className="px-3 py-1.5 text-gray-400">—</td>
              <td className="px-3 py-1.5 text-right tabular-nums text-gray-400">—</td>
              <td className="px-3 py-1.5 text-right tabular-nums">{totalFlowM3h.toFixed(3)}</td>
              {hasMixers && <td className="px-3 py-1.5" />}
              <td className="px-3 py-1.5 text-right tabular-nums" title="Normleistung der Heizkörper; Fußbodenflächen haben keine Normleistung und werden als Fläche angegeben">
                {Math.round(totalNominalW)}
                {totalFloorAreaM2 > 0 && <span className="font-normal text-gray-500"> + {Math.round(totalFloorAreaM2 * 10) / 10} m² FBH</span>}
              </td>
              <td className="px-3 py-1.5 text-right tabular-nums">{Math.round(totalCalcW)}</td>
              <td className="px-3 py-1.5 text-right tabular-nums text-gray-400">
                {networkReturnTemp != null ? networkReturnTemp.toFixed(1) : '—'}
              </td>
              <td className="px-3 py-1.5" colSpan={4}></td>
            </tr>
          </tfoot>
        </table>

        {/* Mischerkreise */}
        {hasMixers && (
          <>
            <div className="px-3 pt-2 pb-1 text-xs font-bold text-gray-500 uppercase tracking-wider border-t border-gray-200 bg-gray-50">
              Mischerkreise
            </div>
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="text-gray-500 text-left bg-gray-50">
                  <th className="px-3 py-1 font-medium border-b border-gray-200">Bezeichnung</th>
                  <th className="px-3 py-1 font-medium border-b border-gray-200 text-right">VL primär → gemischt (Soll)<br/><span className="font-normal text-gray-400">°C</span></th>
                  <th className="px-3 py-1 font-medium border-b border-gray-200 text-right">RL<br/><span className="font-normal text-gray-400">°C</span></th>
                  <th className="px-3 py-1 font-medium border-b border-gray-200 text-right">Primär / Sekundär<br/><span className="font-normal text-gray-400">m³/h</span></th>
                  <th className="px-3 py-1 font-medium border-b border-gray-200 text-right">Stellung<br/><span className="font-normal text-gray-400">%</span></th>
                  <th className="px-3 py-1 font-medium border-b border-gray-200 text-right">Pumpe<br/><span className="font-normal text-gray-400">mBar</span></th>
                  <th className="px-3 py-1 font-medium border-b border-gray-200 text-right">Leistung<br/><span className="font-normal text-gray-400">W</span></th>
                </tr>
              </thead>
              <tbody>
                {mixers.map(m => {
                  const md = nodes.find(n => n.id === m.nodeId)?.data as MixerData | undefined;
                  const missed = m.supplyTemp < m.targetTemp - 0.5;
                  return (
                    <tr key={m.nodeId} className="border-t border-gray-100 hover:bg-gray-50">
                      <td className="px-3 py-1 font-medium text-gray-700">{md?.label ?? m.nodeId}</td>
                      <td className={`px-3 py-1 text-right tabular-nums ${missed ? 'text-amber-700' : ''}`}>
                        {m.primarySupplyTemp.toFixed(1)} → {m.supplyTemp.toFixed(1)} ({m.targetTemp.toFixed(1)})
                      </td>
                      <td className="px-3 py-1 text-right tabular-nums">{m.returnTemp.toFixed(1)}</td>
                      <td className="px-3 py-1 text-right tabular-nums">{m.primaryFlowM3h.toFixed(3)} / {m.secondaryFlowM3h.toFixed(3)}</td>
                      <td className="px-3 py-1 text-right tabular-nums">{(m.valvePos * 100).toFixed(0)}</td>
                      <td className="px-3 py-1 text-right tabular-nums">{paToMbar(m.pumpPressurePa).toFixed(0)}</td>
                      <td className="px-3 py-1 text-right tabular-nums">{Math.round(m.heatW)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </>
        )}

        {/* Strangregulierventile */}
        {balancingValves.length > 0 && (
          <>
            <div className="px-3 pt-2 pb-1 text-xs font-bold text-gray-500 uppercase tracking-wider border-t border-gray-200 bg-gray-50">
              Strangregulierventile
            </div>
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="text-gray-500 text-left bg-gray-50">
                  <th className="px-3 py-1 font-medium border-b border-gray-200">Leitung</th>
                  <th className="px-3 py-1 font-medium border-b border-gray-200">Ventil</th>
                  <th className="px-3 py-1 font-medium border-b border-gray-200 text-right">Einstellung<br/><span className="font-normal text-gray-400">Umdrehungen</span></th>
                  <th className="px-3 py-1 font-medium border-b border-gray-200 text-right">kV<br/><span className="font-normal text-gray-400">m³/h</span></th>
                  <th className="px-3 py-1 font-medium border-b border-gray-200 text-right">Volumenstrom<br/><span className="font-normal text-gray-400">m³/h</span></th>
                  <th className="px-3 py-1 font-medium border-b border-gray-200 text-right">Δp Ventil<br/><span className="font-normal text-gray-400">mBar</span></th>
                </tr>
              </thead>
              <tbody>
                {balancingValves.map(b => (
                  <tr key={b.id} className="border-t border-gray-100 hover:bg-gray-50">
                    <td className="px-3 py-1 text-gray-700">{b.from} → {b.to}</td>
                    <td className="px-3 py-1 text-gray-500">{b.name}</td>
                    <td className="px-3 py-1 text-right tabular-nums">{b.setting.toFixed(2)}</td>
                    <td className="px-3 py-1 text-right tabular-nums">{b.kv.toFixed(3)}</td>
                    <td className="px-3 py-1 text-right tabular-nums">{b.flow.toFixed(3)}</td>
                    <td className="px-3 py-1 text-right tabular-nums">{paToMbar(b.dpPa).toFixed(1)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}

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
