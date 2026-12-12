import type { SimulationResult, EnergyBalance } from '../engine/simulation';
import { designHeatLoadW } from '../engine/thermodynamics';
import { groupRooms, syncRoomFields } from '../engine/rooms';
import type { HydraNode, RadiatorData, HeatGeneratorData, BufferData, GlobalParams } from '../types';

// ── COP / SPF calculation ────────────────────────────────────────────────────

/** Instantaneous COP for an air-to-water heat pump using Carnot with realistic efficiency. */
function computeCOP(supplyTempC: number, outsideTempC: number): number {
  const eta = 0.45; // typical seasonal efficiency factor for air-to-water HP
  const T_cond = supplyTempC + 5 + 273.15;  // condensing temp [K] (+5 K condenser approach)
  const T_evap = outsideTempC - 5 + 273.15; // evaporating temp [K] (-5 K evaporator approach)
  if (T_cond <= T_evap + 1) return 1;
  return Math.max(1, eta * T_cond / (T_cond - T_evap));
}

// ── Energy report types ──────────────────────────────────────────────────────

export interface RadiatorEnergyRow {
  nodeId: string;
  label: string;
  deliveredWh: number;
  theoreticalWh: number;  // steady-state demand: roomHeatLoss × (targetTemp − outsideTemp) × hours
  overheatingWh: number;  // delivered − theoretical (positive = overheated)
  overheatingPct: number;
  /** Sollwert des Raums [°C]. */
  targetTempC: number;
  /**
   * Simulationszeit, zu der die Raumtemperatur **erstmals** den Sollwert
   * innerhalb der Toleranz erreicht [min]; `null` = nie erreicht.
   */
  targetReachedMin: number | null;
  /** Abweichung zur Zieltemperatur am Simulationsende [K] (positiv = zu warm). */
  endDeviationK: number;
}

/** Toleranzband um die Zieltemperatur, in dem der Raum als „erreicht“ gilt [K]. */
export const TARGET_TOLERANCE_K = 0.5;

export interface GeneratorEnergyRow {
  label: string;
  generatedWh: number;
  spf: number | null; // seasonal performance factor (null if not a heat pump context)
  avgSupplyTempC: number;
}

export interface EnergyReport {
  radiators: RadiatorEnergyRow[];
  generator: GeneratorEnergyRow | null;
  bufferLossWh: number | null;       // cumulative heat loss from buffer insulation
  bufferEnergyDeltaWh: number | null; // stored energy change: positive = buffer gained energy
  simDurationH: number;
  outsideTempC: number;
}

export function computeEnergyReport(
  result: SimulationResult,
  nodes: HydraNode[],
  globalParams: GlobalParams
): EnergyReport {
  if (result.length < 2) return { radiators: [], generator: null, bufferLossWh: null, bufferEnergyDeltaWh: null, simDurationH: 0, outsideTempC: globalParams.outsideTemp };

  const simDurationH = result[result.length - 1].time / 3600;
  const outsideTemp = globalParams.outsideTemp;

  // ── Radiator energy ──────────────────────────────────────────────────────
  // Eine Zeile je Raum (mehrere Heizflächen eines Raums zusammengefasst)
  const rooms = groupRooms(syncRoomFields(nodes)).rooms;
  const deliveredByRad = new Map<string, number>(); // Wh
  for (const r of result[0].radiators) deliveredByRad.set(r.nodeId, 0);

  for (let i = 1; i < result.length; i++) {
    const dt_h = (result[i].time - result[i - 1].time) / 3600;
    for (const r of result[i].radiators) {
      // An den Raum abgegeben (Fußbodenheizung: ohne den Anteil, der im Estrich steckt)
      deliveredByRad.set(r.nodeId, (deliveredByRad.get(r.nodeId) ?? 0) + (r.roomHeatW ?? r.heatW) * dt_h);
    }
  }

  const radiators: RadiatorEnergyRow[] = rooms.map(room => {
    const d: RadiatorData = room.lead;
    const n = { id: room.leadId };
    const delivered = room.memberIds.reduce((s, id) => s + (deliveredByRad.get(id) ?? 0), 0);
    const theoretical = designHeatLoadW(d.roomHeatLoss, d.roomStartTemp, outsideTemp) * simDurationH;
    const overheating = delivered - theoretical;

    // Wann erreicht der Raum erstmals den Sollwert (innerhalb der Toleranz)?
    let targetReachedMin: number | null = null;
    let endTemp = (d.roomStartTemp ?? 20);
    for (const p of result) {
      const rad = p.radiators.find(r => r.nodeId === n.id);
      if (!rad) continue;
      endTemp = rad.roomTemp;
      if (targetReachedMin === null && Math.abs(rad.roomTemp - d.targetTemp) <= TARGET_TOLERANCE_K) {
        targetReachedMin = p.time / 60;
      }
    }

    return {
      nodeId: n.id,
      label: room.memberIds.length > 1 ? `${room.name} (${room.memberIds.length} Heizflächen)` : (room.named ? `${room.name} – ${d.label}` : d.label),
      deliveredWh: delivered,
      theoreticalWh: theoretical,
      overheatingWh: overheating,
      overheatingPct: theoretical > 0.1 ? (overheating / theoretical) * 100 : 0,
      targetTempC: d.targetTemp,
      targetReachedMin,
      endDeviationK: endTemp - d.targetTemp,
    };
  });

  // ── Generator energy + SPF ───────────────────────────────────────────────
  const genNode = nodes.find(n => n.type === 'heat-generator');
  const hasGeneratorData = result.some(d => d.buffer?.generatorPowerW !== undefined);

  let generator: GeneratorEnergyRow | null = null;
  if (hasGeneratorData) {
    let totalHeatWh = 0;
    let totalElecWh = 0;
    let weightedSupply = 0;
    let weightBase = 0;

    for (let i = 1; i < result.length; i++) {
      const buf = result[i].buffer;
      if (!buf) continue;
      const dt_h = (result[i].time - result[i - 1].time) / 3600;
      const P = buf.generatorPowerW;
      const VL = buf.generatorSupplyTemp ?? buf.sensorTemp ?? 60;
      const cop = computeCOP(VL, outsideTemp);
      totalHeatWh += P * dt_h;
      totalElecWh += (P / cop) * dt_h;
      weightedSupply += VL * P * dt_h;
      weightBase += P * dt_h;
    }

    const spf = totalElecWh > 0.001 ? totalHeatWh / totalElecWh : null;
    const avgVL = weightBase > 0.001 ? weightedSupply / weightBase : 0;

    generator = {
      label: genNode ? (genNode.data as HeatGeneratorData).label : 'Wärmeerzeuger',
      generatedWh: totalHeatWh,
      spf,
      avgSupplyTempC: avgVL,
    };
  }

  // ── Buffer heat loss & energy delta ─────────────────────────────────────
  const bufNode = nodes.find(n => n.type === 'buffer');
  let bufferLossWh: number | null = null;
  let bufferEnergyDeltaWh: number | null = null;

  if (bufNode && result[0].buffer) {
    const bufData = bufNode.data as BufferData;
    const heatLossUA = (bufData as any).bufferHeatLoss ?? 5; // W/K
    const bufVolumeM3 = ((bufData as any).bufferVolume ?? 200) / 1000; // L → m³
    const RHO_CP = 975 * 4180; // J/(m³·K)
    const ambientTemp = outsideTemp + 20; // indoor buffer location

    let totalLossWh = 0;
    let energyInitJ = 0, energyFinalJ = 0;

    const first = result[0].buffer;
    const last  = result[result.length - 1].buffer;

    if (first?.layerTemps && last?.layerTemps) {
      const nLayers = first.layerTemps.length;
      const V_layer = bufVolumeM3 / nLayers;
      first.layerTemps.forEach(T => { energyInitJ  += T * V_layer * RHO_CP; });
      last.layerTemps.forEach(T  => { energyFinalJ += T * V_layer * RHO_CP; });
    }

    // Buffer heat loss: integrate UA × (T_avg_buffer − T_ambient) × dt over all steps
    for (let i = 1; i < result.length; i++) {
      const buf = result[i].buffer;
      if (!buf?.layerTemps) continue;
      const dt_h = (result[i].time - result[i - 1].time) / 3600;
      const T_avg = buf.layerTemps.reduce((s, T) => s + T, 0) / buf.layerTemps.length;
      totalLossWh += heatLossUA * Math.max(0, T_avg - ambientTemp) * dt_h;
    }

    bufferLossWh = totalLossWh;
    bufferEnergyDeltaWh = (energyFinalJ - energyInitJ) / 3600; // J → Wh
  }

  return { radiators, generator, bufferLossWh, bufferEnergyDeltaWh, simDurationH, outsideTempC: outsideTemp };
}

// ── CSV export ───────────────────────────────────────────────────────────────

export function exportEnergyReportCSV(report: EnergyReport): void {
  const fmt = (wh: number) => (wh / 1000).toFixed(3); // → kWh
  const fmtN = (n: number) => n.toFixed(1);

  const headers = [
    'Typ', 'Bezeichnung',
    'Gelieferte Energie (kWh)', 'Theoretischer Bedarf (kWh)',
    'Überheizung (kWh)', 'Überheizung (%)',
    'Zieltemperatur erreicht (min)', 'Abweichung Ende (K)',
    'Arbeitszahl (SPF)', 'Mittlere VL-Temperatur (°C)',
  ];

  const rows: string[][] = report.radiators.map(r => [
    'Heizkörper', r.label,
    fmt(r.deliveredWh), fmt(r.theoreticalWh),
    fmt(r.overheatingWh), fmtN(r.overheatingPct),
    r.targetReachedMin != null ? r.targetReachedMin.toFixed(1) : 'nie',
    (r.endDeviationK >= 0 ? '+' : '') + r.endDeviationK.toFixed(2),
    '', '',
  ]);

  if (report.generator) {
    const g = report.generator;
    rows.push([
      'Wärmeerzeuger', g.label,
      fmt(g.generatedWh), '',
      '', '',
      '', '',
      g.spf != null ? g.spf.toFixed(2) : '',
      fmtN(g.avgSupplyTempC),
    ]);
  }

  if (report.bufferLossWh != null) {
    rows.push(['Pufferspeicher', 'Wärmeverlust (Isolation)', fmt(report.bufferLossWh), '', '', '', '', '', '', '']);
  }
  if (report.bufferEnergyDeltaWh != null) {
    const delta = report.bufferEnergyDeltaWh;
    rows.push(['Pufferspeicher', `Energiedifferenz Start→Ende (${delta >= 0 ? '+' : ''}${fmt(delta)} kWh)`, fmt(Math.abs(delta)), '', '', '', '', '', '', '']);
  }

  const csv = [headers.join(','), ...rows.map(r => r.map(v => `"${v}"`).join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `hydra-sim-energie-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

// ── Display component ─────────────────────────────────────────────────────────

interface Props {
  result: SimulationResult;
  nodes: HydraNode[];
  globalParams: GlobalParams;
  balance?: EnergyBalance | null;
}

function kWh(wh: number) { return (wh / 1000).toFixed(2); }

export function EnergyReport({ result, nodes, globalParams, balance }: Props) {
  const report = computeEnergyReport(result, nodes, globalParams);

  if (result.length < 2) {
    return <p className="text-xs text-gray-400 p-4">Keine Simulationsergebnisse vorhanden.</p>;
  }

  const totalDelivered = report.radiators.reduce((s, r) => s + r.deliveredWh, 0);
  const totalTheoretical = report.radiators.reduce((s, r) => s + r.theoreticalWh, 0);
  const totalOverheating = totalDelivered - totalTheoretical;

  return (
    <div className="flex flex-col h-full overflow-auto">
      <div className="flex items-center gap-3 px-4 py-2 bg-gray-50 border-b border-gray-100 shrink-0">
        <span className="text-xs text-gray-500">
          Simulationsdauer: <strong>{report.simDurationH.toFixed(2)} h</strong>
          {' · '}Außentemperatur: <strong>{report.outsideTempC} °C</strong>
        </span>
        <button
          className="ml-auto text-xs bg-gray-100 hover:bg-gray-200 text-gray-600 px-2 py-0.5 rounded"
          onClick={() => exportEnergyReportCSV(report)}
        >
          ↓ CSV
        </button>
      </div>

      <div className="overflow-auto flex-1 px-4 py-3">
        {/* ── Energy balance reconciliation ───────────────────────────────── */}
        {balance && (
          <table className="w-full text-xs border-collapse mb-4">
            <thead>
              <tr className="bg-slate-100 text-gray-600 text-left">
                <th className="border border-gray-200 px-2 py-1" colSpan={3}>
                  Energiebilanz – wohin geht die erzeugte Wärme?
                </th>
              </tr>
              <tr className="bg-slate-50 text-gray-500 text-left">
                <th className="border border-gray-200 px-2 py-1">Posten</th>
                <th className="border border-gray-200 px-2 py-1 text-right">Energie (kWh)</th>
                <th className="border border-gray-200 px-2 py-1 text-right">Anteil</th>
              </tr>
            </thead>
            <tbody>
              <tr className="font-semibold bg-orange-50">
                <td className="border border-gray-200 px-2 py-1">Erzeugte Wärme (Wärmeerzeuger)</td>
                <td className="border border-gray-200 px-2 py-1 text-right tabular-nums text-orange-700">
                  {kWh(balance.generatorHeatWh)}
                </td>
                <td className="border border-gray-200 px-2 py-1 text-right text-gray-400">100 %</td>
              </tr>
              <tr>
                <td className="border border-gray-200 px-2 py-1 pl-5">→ an Heizkörper abgegeben</td>
                <td className="border border-gray-200 px-2 py-1 text-right tabular-nums text-green-700">
                  −{kWh(balance.radiatorHeatWh)}
                </td>
                <td className="border border-gray-200 px-2 py-1 text-right tabular-nums text-gray-500">
                  {balance.generatorHeatWh > 0.1 ? ((balance.radiatorHeatWh / balance.generatorHeatWh) * 100).toFixed(1) : '0.0'} %
                </td>
              </tr>
              {Math.abs(balance.bufferLossWh) > 0.001 && (
                <tr>
                  <td className="border border-gray-200 px-2 py-1 pl-5">→ Puffer-Wärmeverlust (Isolation)</td>
                  <td className="border border-gray-200 px-2 py-1 text-right tabular-nums text-amber-600">
                    −{kWh(balance.bufferLossWh)}
                  </td>
                  <td className="border border-gray-200 px-2 py-1 text-right tabular-nums text-gray-500">
                    {balance.generatorHeatWh > 0.1 ? ((balance.bufferLossWh / balance.generatorHeatWh) * 100).toFixed(1) : '0.0'} %
                  </td>
                </tr>
              )}
              {Math.abs(balance.bufferStorageWh) > 0.001 && (
                <tr>
                  <td className="border border-gray-200 px-2 py-1 pl-5">
                    → im Puffer gespeichert {balance.bufferStorageWh < 0 ? '(entladen)' : '(aufgeladen)'}
                  </td>
                  <td className="border border-gray-200 px-2 py-1 text-right tabular-nums text-blue-600">
                    −{kWh(balance.bufferStorageWh)}
                  </td>
                  <td className="border border-gray-200 px-2 py-1 text-right tabular-nums text-gray-500">
                    {balance.generatorHeatWh > 0.1 ? ((balance.bufferStorageWh / balance.generatorHeatWh) * 100).toFixed(1) : '0.0'} %
                  </td>
                </tr>
              )}
              {Math.abs(balance.defrostExtractWh ?? 0) > 0.001 && (
                <tr>
                  <td className="border border-gray-200 px-2 py-1 pl-5">→ Abtau-Entzug (aus dem Umlaufwasser)</td>
                  <td className="border border-gray-200 px-2 py-1 text-right tabular-nums text-sky-600">
                    −{kWh(balance.defrostExtractWh)}
                  </td>
                  <td className="border border-gray-200 px-2 py-1 text-right tabular-nums text-gray-500">
                    {balance.generatorHeatWh > 0.1 ? ((balance.defrostExtractWh / balance.generatorHeatWh) * 100).toFixed(1) : '0.0'} %
                  </td>
                </tr>
              )}
              <tr className="text-gray-400">
                <td className="border border-gray-200 px-2 py-1 pl-5 italic">Rest (numerische Abweichung)</td>
                <td className="border border-gray-200 px-2 py-1 text-right tabular-nums">
                  {kWh(balance.waterSideResidualWh)}
                </td>
                <td className="border border-gray-200 px-2 py-1 text-right tabular-nums">
                  {balance.generatorHeatWh > 0.1 ? ((balance.waterSideResidualWh / balance.generatorHeatWh) * 100).toFixed(1) : '0.0'} %
                </td>
              </tr>

              {/* Room side */}
              <tr className="font-semibold bg-slate-50">
                <td className="border border-gray-200 px-2 py-1">Raumseite: Wärmeeintrag</td>
                <td className="border border-gray-200 px-2 py-1 text-right tabular-nums text-green-700">
                  {kWh(balance.radiatorHeatWh + balance.externalHeatWh)}
                </td>
                <td className="border border-gray-200 px-2 py-1" />
              </tr>
              <tr>
                <td className="border border-gray-200 px-2 py-1 pl-5">→ Verlust über Gebäudehülle (tatsächlicher Bedarf)</td>
                <td className="border border-gray-200 px-2 py-1 text-right tabular-nums text-red-600">
                  −{kWh(balance.envelopeLossWh)}
                </td>
                <td className="border border-gray-200 px-2 py-1 text-right tabular-nums text-gray-500">
                  {balance.radiatorHeatWh + balance.externalHeatWh > 0.1
                    ? ((balance.envelopeLossWh / (balance.radiatorHeatWh + balance.externalHeatWh)) * 100).toFixed(1) : '0.0'} %
                </td>
              </tr>
              {Math.abs(balance.roomStorageWh) > 0.001 && (
                <tr>
                  <td className="border border-gray-200 px-2 py-1 pl-5">→ in Raumluft/Bauteilen gespeichert</td>
                  <td className="border border-gray-200 px-2 py-1 text-right tabular-nums text-blue-600">
                    −{kWh(balance.roomStorageWh)}
                  </td>
                  <td className="border border-gray-200 px-2 py-1 text-right tabular-nums text-gray-500">
                    {balance.radiatorHeatWh + balance.externalHeatWh > 0.1
                      ? ((balance.roomStorageWh / (balance.radiatorHeatWh + balance.externalHeatWh)) * 100).toFixed(1) : '0.0'} %
                  </td>
                </tr>
              )}
              {Math.abs(balance.pipeStorageWh) > 0.001 && (
                <tr>
                  <td className="border border-gray-200 px-2 py-1 pl-5">→ im Rohrwasser gespeichert</td>
                  <td className="border border-gray-200 px-2 py-1 text-right tabular-nums text-cyan-600">
                    −{kWh(balance.pipeStorageWh)}
                  </td>
                  <td className="border border-gray-200 px-2 py-1 text-right tabular-nums text-gray-500">
                    {balance.radiatorHeatWh + balance.externalHeatWh > 0.1
                      ? ((balance.pipeStorageWh / (balance.radiatorHeatWh + balance.externalHeatWh)) * 100).toFixed(1) : '0.0'} %
                  </td>
                </tr>
              )}
              {Math.abs(balance.screedStorageWh ?? 0) > 0.001 && (
                <tr>
                  <td className="border border-gray-200 px-2 py-1 pl-5" title="Fußbodenheizung: Wärme, die im Estrich steckt und noch nicht im Raum angekommen ist">
                    → im Estrich (Fußbodenheizung) gespeichert
                  </td>
                  <td className="border border-gray-200 px-2 py-1 text-right tabular-nums text-orange-600">
                    −{kWh(balance.screedStorageWh)}
                  </td>
                  <td className="border border-gray-200 px-2 py-1 text-right tabular-nums text-gray-500">
                    {balance.radiatorHeatWh + balance.externalHeatWh > 0.1
                      ? ((balance.screedStorageWh / (balance.radiatorHeatWh + balance.externalHeatWh)) * 100).toFixed(1) : '0.0'} %
                  </td>
                </tr>
              )}
              {Math.abs(balance.externalHeatWh) > 0.001 && (
                <tr>
                  <td className="border border-gray-200 px-2 py-1 pl-5">+ Fremdwärmequellen</td>
                  <td className="border border-gray-200 px-2 py-1 text-right tabular-nums text-amber-600">
                    +{kWh(balance.externalHeatWh)}
                  </td>
                  <td className="border border-gray-200 px-2 py-1" />
                </tr>
              )}
              <tr className="text-gray-400">
                <td className="border border-gray-200 px-2 py-1 pl-5 italic">Rest (numerische Abweichung)</td>
                <td className="border border-gray-200 px-2 py-1 text-right tabular-nums">
                  {kWh(balance.roomSideResidualWh)}
                </td>
                <td className="border border-gray-200 px-2 py-1" />
              </tr>
            </tbody>
          </table>
        )}
        <p className="text-xs text-gray-400 -mt-3 mb-4">
          Das Rohrwasser ist im Modell thermisch an den Raum gekoppelt (C_eff = Raumkapazität + Rohrinhalt),
          daher erscheint es auf der Raumseite. Ein Rest &gt; 5 % auf der Wasserseite deutet auf die
          quasistationäre Vorlauftemperatur-Annahme ohne Pufferspeicher hin.
        </p>

        {/* Radiator table */}
        <table className="w-full text-xs border-collapse mb-1">
          <thead>
            <tr className="bg-gray-50 text-gray-500 text-left">
              <th className="border border-gray-200 px-2 py-1">Heizkörper</th>
              <th className="border border-gray-200 px-2 py-1 text-right">Geliefert (kWh)</th>
              <th className="border border-gray-200 px-2 py-1 text-right">Bedarf* (kWh)</th>
              <th className="border border-gray-200 px-2 py-1 text-right">Überheizung (kWh)</th>
              <th className="border border-gray-200 px-2 py-1 text-right">Überheizung (%)</th>
              <th className="border border-gray-200 px-2 py-1 text-right"
                title={`Zeit, bis die Raumtemperatur erstmals den Sollwert ±${TARGET_TOLERANCE_K} K erreicht`}>
                Ziel ±{TARGET_TOLERANCE_K} K in (min)
              </th>
              <th className="border border-gray-200 px-2 py-1 text-right">Abw. Ende (K)</th>
            </tr>
          </thead>
          <tbody>
            {report.radiators.map(r => {
              const reached = r.targetReachedMin != null;
              return (
                <tr key={r.nodeId} className="hover:bg-gray-50">
                  <td className="border border-gray-200 px-2 py-1 font-medium">
                    {r.label}
                    <span className="text-gray-400"> · Soll {r.targetTempC} °C</span>
                  </td>
                  <td className="border border-gray-200 px-2 py-1 text-right tabular-nums">{kWh(r.deliveredWh)}</td>
                  <td className="border border-gray-200 px-2 py-1 text-right tabular-nums text-gray-500">{kWh(r.theoreticalWh)}</td>
                  <td className={`border border-gray-200 px-2 py-1 text-right tabular-nums ${r.overheatingWh > 0 ? 'text-amber-600' : 'text-green-600'}`}>
                    {r.overheatingWh >= 0 ? '+' : ''}{kWh(r.overheatingWh)}
                  </td>
                  <td className={`border border-gray-200 px-2 py-1 text-right tabular-nums ${r.overheatingPct > 5 ? 'text-amber-600' : 'text-gray-700'}`}>
                    {r.overheatingWh >= 0 ? '+' : ''}{r.overheatingPct.toFixed(1)} %
                  </td>
                  <td className={`border border-gray-200 px-2 py-1 text-right tabular-nums ${reached ? 'text-green-700' : 'text-amber-600'}`}>
                    {reached ? r.targetReachedMin!.toFixed(1) : 'nie erreicht'}
                  </td>
                  <td className={`border border-gray-200 px-2 py-1 text-right tabular-nums ${Math.abs(r.endDeviationK) <= TARGET_TOLERANCE_K ? 'text-green-700' : 'text-amber-600'}`}>
                    {r.endDeviationK >= 0 ? '+' : ''}{r.endDeviationK.toFixed(2)}
                  </td>
                </tr>
              );
            })}
            {/* Total row */}
            <tr className="bg-gray-50 font-semibold">
              <td className="border border-gray-200 px-2 py-1">Gesamt</td>
              <td className="border border-gray-200 px-2 py-1 text-right tabular-nums">{kWh(totalDelivered)}</td>
              <td className="border border-gray-200 px-2 py-1 text-right tabular-nums text-gray-500">{kWh(totalTheoretical)}</td>
              <td className={`border border-gray-200 px-2 py-1 text-right tabular-nums ${totalOverheating > 0 ? 'text-amber-600' : 'text-green-600'}`}>
                {totalOverheating >= 0 ? '+' : ''}{kWh(totalOverheating)}
              </td>
              <td className={`border border-gray-200 px-2 py-1 text-right tabular-nums ${(totalOverheating / Math.max(0.1, totalTheoretical)) * 100 > 5 ? 'text-amber-600' : 'text-gray-700'}`}>
                {totalOverheating >= 0 ? '+' : ''}{totalTheoretical > 0.1 ? ((totalOverheating / totalTheoretical) * 100).toFixed(1) : '0.0'} %
              </td>
              <td className="border border-gray-200 px-2 py-1 text-right tabular-nums text-gray-500">
                {report.radiators.filter(r => r.targetReachedMin != null).length}/{report.radiators.length} erreicht
              </td>
              <td className="border border-gray-200 px-2 py-1 text-right tabular-nums text-gray-500">
                max ±{Math.max(...report.radiators.map(r => Math.abs(r.endDeviationK)), 0).toFixed(2)} K
              </td>
            </tr>
          </tbody>
        </table>
        <p className="text-xs text-gray-400 mb-4">
          * Bedarf = Wärmeverlust × (Zieltemperatur − Außentemperatur) × Simulationsdauer (Auslegungswert, nicht Ist-Bedarf).
          {' '}„Ziel ±{TARGET_TOLERANCE_K} K in (min)“ = Simulationszeit, zu der die Raumtemperatur den Sollwert erstmals
          erreicht; „Abw. Ende (K)“ = Abweichung zur Zieltemperatur am Simulationsende.
        </p>

        {/* Generator / heat pump */}
        {report.generator && (
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="bg-orange-50 text-gray-500 text-left">
                <th className="border border-gray-200 px-2 py-1">Wärmeerzeuger</th>
                <th className="border border-gray-200 px-2 py-1 text-right">Erzeugte Energie (kWh)</th>
                <th className="border border-gray-200 px-2 py-1 text-right">Mittl. VL-Temp. (°C)</th>
                <th className="border border-gray-200 px-2 py-1 text-right">Arbeitszahl SPF</th>
                <th className="border border-gray-200 px-2 py-1 text-right">Elektroenergie* (kWh)</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td className="border border-gray-200 px-2 py-1 font-medium">{report.generator.label}</td>
                <td className="border border-gray-200 px-2 py-1 text-right tabular-nums">{kWh(report.generator.generatedWh)}</td>
                <td className="border border-gray-200 px-2 py-1 text-right tabular-nums">{report.generator.avgSupplyTempC.toFixed(1)}</td>
                <td className="border border-gray-200 px-2 py-1 text-right tabular-nums font-semibold text-orange-700">
                  {report.generator.spf != null ? report.generator.spf.toFixed(2) : '—'}
                </td>
                <td className="border border-gray-200 px-2 py-1 text-right tabular-nums text-gray-500">
                  {report.generator.spf != null ? kWh(report.generator.generatedWh / report.generator.spf) : '—'}
                </td>
              </tr>
            </tbody>
          </table>
        )}
        {report.generator?.spf != null && (
          <p className="text-xs text-gray-400 mt-2">
            * SPF (Arbeitszahl) Luft/Wasser-Wärmepumpe: η=0.45 × Carnot-COP, berechnet pro Simulationsschritt aus Vorlauftemp. & Außentemp. ({report.outsideTempC} °C),
            gewichtet über erzeugte Wärme. T_Kond = VL+5 K, T_Verd = T_außen−5 K.
          </p>
        )}

        {/* Buffer heat balance */}
        {(report.bufferLossWh != null || report.bufferEnergyDeltaWh != null) && (
          <table className="w-full text-xs border-collapse mt-4">
            <thead>
              <tr className="bg-cyan-50 text-gray-500 text-left">
                <th className="border border-gray-200 px-2 py-1">Pufferspeicher</th>
                <th className="border border-gray-200 px-2 py-1 text-right">Wert (kWh)</th>
                <th className="border border-gray-200 px-2 py-1">Erläuterung</th>
              </tr>
            </thead>
            <tbody>
              {report.bufferLossWh != null && (
                <tr>
                  <td className="border border-gray-200 px-2 py-1 font-medium">Wärmeverlust (Isolation)</td>
                  <td className="border border-gray-200 px-2 py-1 text-right tabular-nums text-amber-600">
                    {kWh(report.bufferLossWh)}
                  </td>
                  <td className="border border-gray-200 px-2 py-1 text-gray-400 text-xs">
                    UA × (T_Puffer_avg − T_Raum) × Zeit
                  </td>
                </tr>
              )}
              {report.bufferEnergyDeltaWh != null && (
                <tr>
                  <td className="border border-gray-200 px-2 py-1 font-medium">
                    Gespeicherte Energie (Start → Ende)
                  </td>
                  <td className={`border border-gray-200 px-2 py-1 text-right tabular-nums font-semibold ${report.bufferEnergyDeltaWh >= 0 ? 'text-green-600' : 'text-orange-600'}`}>
                    {report.bufferEnergyDeltaWh >= 0 ? '+' : ''}{kWh(report.bufferEnergyDeltaWh)}
                  </td>
                  <td className="border border-gray-200 px-2 py-1 text-gray-400 text-xs">
                    {report.bufferEnergyDeltaWh >= 0
                      ? 'Puffer am Ende wärmer (Energie noch nutzbar)'
                      : 'Puffer am Ende kälter (Energie wurde genutzt)'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
