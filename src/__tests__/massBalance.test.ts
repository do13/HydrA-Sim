import { describe, it, expect } from 'vitest';
import { solveHydraulics } from '../engine/hydraulics';
import { runSimulation } from '../engine/simulation';
import type { HydraNode, PipeEdgeData, GlobalParams } from '../types';
import hydraTool from '../../examples/hydra tool.json';
import hydraKvsHoch from '../../examples/hydra_kvs_hoch.json';

type Net = { nodes: HydraNode[]; edges: PipeEdgeData[]; globalParams: GlobalParams };

const nets: Record<string, Net> = {
  'hydra tool (kVs 0,4)': hydraTool as unknown as Net,
  'hydra_kvs_hoch (kVs 2,5)': hydraKvsHoch as unknown as Net,
};

/**
 * Massen- und Energiebilanz der Verteilung.
 *
 * Regression zu einem Fehler in `solveHydraulics`: der Kunden-Baum wurde nur um
 * den Verlust der Hauptleitung entlastet, die **in Reihe** liegende
 * Rücklaufkette (z. B. Reihenpuffer → Erzeuger) aber nicht. Dadurch zogen die
 * Parallelzweige zusammen mehr Volumenstrom als der Kreis führte (im Beispiel
 * 2,88 m³/h bei 1,00 m³/h Zulauf) – die Verteilung erzeugte Masse und damit
 * Wärme, was als riesige Abweichung in der Wasserbilanz sichtbar wurde
 * (−52 % bzw. −137 % der Erzeugerwärme).
 */
describe('Hydraulik – Massenbilanz der Verteilung', () => {
  for (const [name, net] of Object.entries(nets)) {
    it(`${name}: Zuflüsse = Abflüsse an jedem Verteiler`, () => {
      const temps = new Map(
        net.nodes.filter(n => n.type === 'radiator')
          .map(n => [n.id, (n.data as { roomStartTemp: number }).roomStartTemp])
      );
      const h = solveHydraulics(net.nodes, net.edges, temps, {
        supplyTemp: net.globalParams.designSupplyTemp,
      });
      expect(h.error).toBeUndefined();

      const sumRadiators = h.radiatorFlows.reduce((s, r) => s + r.flowM3h, 0);
      expect(sumRadiators).toBeCloseTo(h.totalFlowM3h, 6);

      for (const n of net.nodes) {
        const out = net.edges.filter(e => e.source === n.id);
        if (out.length < 2) continue;
        const qIn = net.edges.filter(e => e.target === n.id)
          .reduce((s, e) => s + (h.edgeFlows.get(e.id) ?? 0), 0);
        const qOut = out.reduce((s, e) => s + (h.edgeFlows.get(e.id) ?? 0), 0);
        expect(qOut, `Verteiler ${n.id}`).toBeCloseTo(qIn, 6);
      }
    });

    it(`${name}: Wasserbilanz der Simulation bleibt geschlossen`, () => {
      const { result, balance, error } = runSimulation(net.nodes, net.edges, net.globalParams);
      expect(error).toBeUndefined();
      expect(result.length).toBeGreaterThan(10);
      const b = balance!;
      expect(b.generatorHeatWh).toBeGreaterThan(0);
      // Die abgegebene Wärme muss der Erzeugerwärme entsprechen (Abweichung nur
      // aus der quasi-stationären Vorlaufannahme und der Pufferspeicherung).
      const residual = Math.abs(b.waterSideResidualWh) / b.generatorHeatWh;
      expect(residual).toBeLessThan(0.02);
      const ratio = b.radiatorHeatWh / b.generatorHeatWh;
      expect(ratio).toBeGreaterThan(0.95);
      expect(ratio).toBeLessThan(1.05);
    });
  }

  it('beide kVs-Varianten liefern praktisch dieselbe Heizenergie', () => {
    const heats = Object.values(nets).map(net => {
      const { balance } = runSimulation(net.nodes, net.edges, net.globalParams);
      return balance!.radiatorHeatWh;
    });
    // Gleiche Heizkörper/Lasten – nur die Ventil-kVs unterscheiden sich
    expect(Math.abs(heats[0] - heats[1]) / heats[0]).toBeLessThan(0.05);
  });
});
