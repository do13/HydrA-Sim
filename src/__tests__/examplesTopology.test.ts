import { describe, it, expect } from 'vitest';
import { runSimulation } from '../engine/simulation';
import { solveHydraulics } from '../engine/hydraulics';
import { discoverTopology } from '../engine/topology';
import type { HydraNode, PipeEdgeData, GlobalParams } from '../types';
import parallelBuffer from '../../examples/parallel_buffer.json';
import seriesBuffer from '../../examples/series_buffer.json';
import defrostCycle from '../../examples/defrost_cycle.json';

type Net = { nodes: HydraNode[]; edges: PipeEdgeData[]; globalParams: GlobalParams };

const nets: Record<string, Net> = {
  parallel_buffer: parallelBuffer as unknown as Net,
  series_buffer: seriesBuffer as unknown as Net,
  defrost_cycle: defrostCycle as unknown as Net,
};

/**
 * Die Beispielnetze der neuen Hydraulik-Topologien müssen ohne Verdrahtungs-
 * warnung laufen und eine geschlossene Wasserbilanz liefern.
 */
describe('Beispielnetze für Puffer-Hydrauliken', () => {
  for (const [name, net] of Object.entries(nets)) {
    it(`${name}: hydraulisch und thermisch konsistent`, () => {
      const topo = discoverTopology(net.nodes, net.edges);
      expect(topo.warnings.map(w => w.code)).toEqual([]);

      const temps = new Map(
        net.nodes.filter(n => n.type === 'radiator')
          .map(n => [n.id, (n.data as { roomStartTemp: number }).roomStartTemp])
      );
      const h = solveHydraulics(net.nodes, net.edges, temps, {
        supplyTemp: net.globalParams.designSupplyTemp,
      });
      expect(h.error).toBeUndefined();
      expect(h.totalFlowM3h).toBeGreaterThan(0);
      // Alle Leitungen der Kreise führen Volumenstrom (Anzeige auf den Rohren)
      for (const e of net.edges) {
        expect(h.edgeFlows.get(e.id)).toBeDefined();
      }

      const { result, balance, error } = runSimulation(net.nodes, net.edges, net.globalParams);
      expect(error).toBeUndefined();
      expect(result.length).toBeGreaterThan(10);
      const b = balance!;
      expect(b.generatorHeatWh).toBeGreaterThan(0);
      expect(b.radiatorHeatWh).toBeGreaterThan(0);
      const residual = Math.abs(b.waterSideResidualWh) / Math.max(1, b.generatorHeatWh);
      expect(residual).toBeLessThan(0.1);
      // VL/RL sind im Datenpunkt verfügbar (Grundlage für Darstellung/Prüfung)
      expect(result[1].supplyTemp).toBeGreaterThan(result[1].returnTemp);
    });
  }

  it('parallel_buffer: Erzeugerpumpe und Heizkreis haben getrennte Volumenströme', () => {
    const net = nets.parallel_buffer;
    const h = solveHydraulics(
      net.nodes, net.edges, new Map([['rad-1', 18], ['rad-2', 18]]),
      { supplyTemp: 70, generatorFlow: 0.8 }
    );
    expect(h.topology?.primaryEdgeIds.sort()).toEqual(['p-prim-rl', 'p-prim-vl']);
    expect(h.primaryFlowM3h).toBeCloseTo(0.8, 6);
    expect(h.edgeFlows.get('p-prim-vl')).toBeCloseTo(0.8, 6);
    expect(Math.abs(h.totalFlowM3h - 0.8)).toBeGreaterThan(0.01);

    // Primärvolumenstrom ist variabel (proportionaler Modus) …
    const { result } = runSimulation(net.nodes, net.edges, net.globalParams);
    const flows = result.map(d => d.buffer?.generatorFlowM3h ?? 0);
    expect(Math.min(...flows)).toBeLessThan(Math.max(...flows) - 0.01);
    // … und im Datenpunkt als eigene Größe verfügbar
    expect(result[5].buffer?.primaryFlowM3h).toBeGreaterThan(0);
  });

  it('series_buffer: Puffer sitzt im Rücklauf, Eingang ist impliziter Heizkreisrücklauf', () => {
    const net = nets.series_buffer;
    const topo = discoverTopology(net.nodes, net.edges);
    expect(topo.rlChain.map(s => s.nodeId)).toEqual(['buf-1']);
    // Eingang bleibt bewusst frei – dort tritt der Heizkreisrücklauf ein
    expect(topo.rlChain[0].inEdgeId).toBeUndefined();
    expect(topo.rlChain[0].outEdgeId).toBe('p-rl-puffer-erzeuger');
    expect(topo.anchor).toEqual({ nodeId: 'buf-1', portId: 'in' });
    expect(topo.implicitReturnPorts).toEqual([{ nodeId: 'buf-1', portId: 'in' }]);
    expect(topo.primaryEdgeIds).toEqual([]);
    // Keine einzige Rücklaufleitung an den Heizkörpern nötig
    expect(net.edges.some(e => e.source.startsWith('rad'))).toBe(false);
  });

  it('parallel_buffer: impliziter Sekundärrücklauf wird ausgewiesen', () => {
    const net = nets.parallel_buffer;
    const topo = discoverTopology(net.nodes, net.edges);
    expect(topo.implicitReturnPorts).toEqual([{ nodeId: 'buf-1', portId: 'sec-bot' }]);
  });

  it('parallel_buffer: Erzeuger-Rücklauf ist der Pufferboden (Hochmischung im Puffer)', () => {
    const net = nets.parallel_buffer;
    const { result, error } = runSimulation(net.nodes, net.edges, net.globalParams);
    expect(error).toBeUndefined();

    for (let i = 1; i < result.length; i++) {
      const b = result[i].buffer!;
      // Rücklauf des Erzeugers = Pufferboden (er saugt unten an) …
      expect(b.generatorReturnTemp).toBeCloseTo(b.bottomTemp, 9);
      // … und nicht der kältere Heizkreisrücklauf
      expect(b.generatorReturnTemp).not.toBeCloseTo(result[i].returnTemp, 1);
      // Vorlauf = Rücklauf + Hub mit dem Primärvolumenstrom
      const Q = Math.max(1e-6, b.primaryFlowM3h / 3600);
      expect(b.generatorSupplyTemp!).toBeCloseTo(
        b.generatorReturnTemp! + b.generatorPowerW / (Q * 975 * 4180), 9
      );
    }

    // Der Heizkreisrücklauf wird auf dem Weg zum Erzeuger hochgemischt:
    // Erzeuger-Rücklauf ist wärmer als der Heizkreisrücklauf
    const last = result[result.length - 1];
    expect(last.buffer!.generatorReturnTemp!).toBeGreaterThan(last.returnTemp + 0.5);
    expect(last.buffer!.generatorReturnTemp!).toBeGreaterThan(last.returnTemp);
  });

  it('defrost_cycle: beide Abtauvorgänge laufen ab und stehen in der Bilanz', () => {
    const net = nets.defrost_cycle;
    const { result, balance, error } = runSimulation(net.nodes, net.edges, net.globalParams);
    expect(error).toBeUndefined();

    const phases = new Set(result.map(p => p.buffer?.defrostPhase).filter(Boolean));
    expect(phases).toContain('pause-before');
    expect(phases).toContain('extract');
    expect(phases).toContain('pause-after');

    // Während des Entzugs ist die Leistung negativ und der Vorlauf kälter als der Rücklauf
    const extract = result.filter(p => p.buffer?.defrostPhase === 'extract');
    expect(extract.length).toBeGreaterThan(10);
    for (const p of extract) {
      expect(p.buffer!.generatorPowerW).toBe(-3000);
      expect(p.buffer!.generatorSupplyTemp!).toBeLessThan(p.buffer!.generatorReturnTemp!);
    }

    // 2 Vorgänge × 600 s × 3000 W = 1000 Wh
    expect(balance!.defrostExtractWh).toBeCloseTo(1000, 6);
    expect(balance!.generatorHeatWh).toBeGreaterThan(0);
  });
});
