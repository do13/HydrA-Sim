import { describe, it, expect } from 'vitest';
import { runSimulation } from '../engine/simulation';
import { discoverTopology } from '../engine/topology';
import type { HydraNode, PipeEdgeData, GlobalParams } from '../types';
import { createDefaultNode } from '../types';

const RHO_CP = 975 * 4180;

/**
 * Prüfnetz für den Reihenpuffer (2-Anschluss):
 *   Erzeuger → Pumpe → Heizkörper → [Puffer] → Erzeuger-Rücklauf
 * `bufferInSupply` zeichnet den Puffer stattdessen in den Vorlauf (Fehlverdrahtung).
 */
function makeSeriesLoop(opts: {
  bufferInSupply?: boolean;
  bufferInitTemp?: number;
  genPower?: number;
  genMode?: 'constant' | 'on-off';
  lockout?: boolean;
} = {}) {
  const o = { bufferInSupply: false, bufferInitTemp: 45, genPower: 4000, genMode: 'constant' as const, lockout: false, ...opts };

  const gen = createDefaultNode('heat-generator', { x: 0, y: 200 });
  gen.id = 'gen';
  Object.assign(gen.data, {
    mode: o.genMode,
    maxPower: o.genPower,
    minPower: 0,
    targetTemp: 65,
    proportionalBand: 5,
    integralTime: 120,
    sensor: { type: 'buffer-layer', layerIndex: 9 },
    onTemp: 60,
    offTemp: 70,
    pumpMode: 'constant',
    pumpMinFlow: 0.3,
    pumpMaxFlow: 1,
    pumpConstantFlow: 0.5,
    lockoutPeriods: o.lockout ? [{ startTime: 0, endTime: 1e9 }] : [],
  });

  const pump = createDefaultNode('pump', { x: 200, y: 0 });
  pump.id = 'pump';
  Object.assign(pump.data, { mode: 'constant-pressure', constantPressure: 8000, constantFlow: 0.5 });

  const rad = createDefaultNode('radiator', { x: 400, y: 0 });
  rad.id = 'rad';
  Object.assign(rad.data, {
    kVs: 0.4, nominalPower: 1500, targetTemp: 20, proportionalBand: 2,
    roomStartTemp: 15, roomHeatCapacity: 50, roomHeatLoss: 80,
  });

  const buf = createDefaultNode('buffer', { x: 600, y: 200 });
  buf.id = 'buf';
  Object.assign(buf.data, {
    topology: 'series-return', bufferVolume: 300, bufferLayers: 10,
    bufferInitTemp: o.bufferInitTemp, bufferHeatLoss: 5, turbulenceFactor: 0.02,
  });

  const edges: PipeEdgeData[] = o.bufferInSupply
    ? [
        { id: 'e1', source: 'gen', sourceHandle: 'hot-out', target: 'pump', type: 'pipe', data: { innerDiameter: 22, length: 2 } },
        { id: 'e2', source: 'pump', sourceHandle: 'out', target: 'buf', targetHandle: 'in', type: 'pipe', data: { innerDiameter: 20, length: 2 } },
        { id: 'e3', source: 'buf', sourceHandle: 'out', target: 'rad', type: 'pipe', data: { innerDiameter: 20, length: 3 } },
        { id: 'e4', source: 'rad', target: 'gen', targetHandle: 'cold-in', type: 'pipe', data: { innerDiameter: 20, length: 2 } },
      ]
    : [
        { id: 'e1', source: 'gen', sourceHandle: 'hot-out', target: 'pump', type: 'pipe', data: { innerDiameter: 22, length: 2 } },
        { id: 'e2', source: 'pump', sourceHandle: 'out', target: 'rad', type: 'pipe', data: { innerDiameter: 20, length: 3 } },
        { id: 'e3', source: 'rad', target: 'buf', targetHandle: 'in', type: 'pipe', data: { innerDiameter: 20, length: 2 } },
        { id: 'e4', source: 'buf', sourceHandle: 'out', target: 'gen', targetHandle: 'cold-in', type: 'pipe', data: { innerDiameter: 22, length: 2 } },
      ];

  return { nodes: [gen, pump, rad, buf] as HydraNode[], edges };
}

const params: GlobalParams = {
  outsideTemp: -5, simDuration: 3600, timeStep: 60, valveActuatorTime: 0,
  designSupplyTemp: 70,
  kvsMaxDpRadiator: 10000, kvsMaxFlowRadiator: 0.5, kvsMinSpread: 3,
  externalHeatSources: [],
};

// ── Topologie ─────────────────────────────────────────────────────────────────

describe('Reihenpuffer – Topologie', () => {
  it('Puffer im Rücklauf ist Teil der Rücklaufkette', () => {
    const { nodes, edges } = makeSeriesLoop();
    const topo = discoverTopology(nodes, edges);
    expect(topo.rlChain.map(s => s.nodeId)).toEqual(['buf']);
    expect(topo.rlChain[0].inEdgeId).toBe('e3');
    expect(topo.rlChain[0].outEdgeId).toBe('e4');
    expect(topo.warnings.map(w => w.code)).toContain('generator-pump-params-ineffective');
  });

  it('Puffer im Vorlauf ist keine Rücklaufkette und wird gewarnt', () => {
    const { nodes, edges } = makeSeriesLoop({ bufferInSupply: true });
    const topo = discoverTopology(nodes, edges);
    expect(topo.rlChain).toEqual([]);
    expect(topo.warnings.map(w => w.code)).toContain('series-buffer-in-supply-line');
  });

  it('offener Eingang = impliziter Heizkreisrücklauf (empfohlene Zeichenweise)', () => {
    const { nodes, edges } = makeSeriesLoop();
    // Rücklaufleitung zum Puffer weglassen – nur buf.out → Erzeuger bleibt
    const withoutReturnPipe = edges.filter(e => e.id !== 'e3');
    const topo = discoverTopology(nodes, withoutReturnPipe);
    expect(topo.rlChain.map(s => s.nodeId)).toEqual(['buf']);
    expect(topo.rlChain[0].inEdgeId).toBeUndefined();
    expect(topo.anchor).toEqual({ nodeId: 'buf', portId: 'in' });
    expect(topo.implicitReturnPorts).toEqual([{ nodeId: 'buf', portId: 'in' }]);
    // Keine Verdrahtungswarnung – nur der Hinweis, dass die Erzeugerpumpe im
    // selben Kreislauf wie die Netzpumpe keine Volumenstrom-Vorgabe bewirkt
    expect(topo.warnings.map(w => w.code)).toEqual(['generator-pump-params-ineffective']);
  });

  it('hängt der Puffer nicht im Rücklauf, wird gewarnt', () => {
    const { nodes, edges } = makeSeriesLoop();
    // Ausgang des Puffers nicht angeschlossen → nicht eingebunden
    const dangling = edges.filter(e => e.id !== 'e4');
    const topo = discoverTopology(nodes, dangling);
    expect(topo.warnings.map(w => w.code)).toContain('series-buffer-not-in-return');
  });
});

// ── Vorlauftemperatur ────────────────────────────────────────────────────────

describe('Reihenpuffer – Vorlauftemperatur', () => {
  it('impliziter Rücklauf liefert dasselbe Ergebnis wie explizit gezeichnet', () => {
    const explicit = makeSeriesLoop();
    const implicit = makeSeriesLoop();
    const implicitEdges = implicit.edges.filter(e => e.id !== 'e3');
    const a = runSimulation(explicit.nodes, explicit.edges, params);
    const b = runSimulation(implicit.nodes, implicitEdges, params);
    expect(a.error).toBeUndefined();
    expect(b.error).toBeUndefined();
    for (let i = 1; i < b.result.length; i++) {
      // Die Rücklaufleitung zum Puffer ist nur 2 m DN20 – hier zählt der Effekt
      expect(b.result[i].supplyTemp).toBeCloseTo(a.result[i].supplyTemp, 0);
      expect(b.result[i].buffer!.topTemp).toBeCloseTo(a.result[i].buffer!.topTemp, 0);
    }
    // Und der Puffer wirkt (nicht wie die Fehlverdrahtung im Vorlauf)
    expect(b.result[b.result.length - 1].buffer!.topTemp).not.toBeCloseTo(45, 1);
  });

  it('VL = Pufferkopf + P / (ṁ · ρ · cp) mit dem Kreislaufvolumenstrom', () => {
    const { nodes, edges } = makeSeriesLoop();
    const { result, error } = runSimulation(nodes, edges, params);
    expect(error).toBeUndefined();
    expect(result.length).toBeGreaterThan(10);

    // Der Hub wird mit dem tatsächlichen Kreislaufvolumenstrom gerechnet,
    // nicht mit der Pumpenvorgabe (0.5 m³/h) – der Kreislauf führt ~0.11 m³/h.
    expect(result[1].totalFlowM3h).toBeLessThan(0.3);

    // Geschlossene Beziehung über die Zeitreihe (explizites Euler:
    // Zustand des Schritts N folgt aus dem Zustand des Schritts N-1)
    for (let i = 1; i < result.length; i++) {
      const prev = result[i - 1];
      const cur = result[i];
      const expected = prev.buffer!.topTemp
        + cur.buffer!.generatorPowerW / (Math.max(1e-6, prev.totalFlowM3h / 3600) * RHO_CP);
      expect(cur.supplyTemp).toBeCloseTo(expected, 6);
    }
  });

  it('VL liegt deutlich über dem Pufferkopf (nicht um Faktor 4 zu niedrig)', () => {
    const { nodes, edges } = makeSeriesLoop();
    const { result } = runSimulation(nodes, edges, params);
    const i = Math.min(30, result.length - 1);
    const prev = result[i - 1];
    const cur = result[i];
    const lift = cur.supplyTemp - prev.buffer!.topTemp;
    const expectedLift = cur.buffer!.generatorPowerW / (Math.max(1e-6, prev.totalFlowM3h / 3600) * RHO_CP);
    expect(lift).toBeCloseTo(expectedLift, 6);
    expect(lift).toBeGreaterThan(20); // ~31 K bei 4 kW und ~0.11 m³/h
  });
});

// ── Zeichnung entscheidet ────────────────────────────────────────────────────

describe('Reihenpuffer – die Verdrahtung bestimmt das Verhalten', () => {
  it('Rücklauf-Position und Vorlauf-Position liefern unterschiedliche Ergebnisse', () => {
    const inReturn = makeSeriesLoop();
    const inSupply = makeSeriesLoop({ bufferInSupply: true });
    const a = runSimulation(inReturn.nodes, inReturn.edges, params);
    const b = runSimulation(inSupply.nodes, inSupply.edges, params);

    expect(a.error).toBeUndefined();
    expect(b.error).toBeUndefined();

    // Vorher (Fehlerbild): beide Verdrahtungen ergaben identische Zeitreihen
    const topo = a.result[Math.floor(a.result.length / 2)].buffer!.topTemp;
    const topB = b.result[Math.floor(b.result.length / 2)].buffer!.topTemp;
    expect(topB).not.toBeCloseTo(topo, 6);

    // Korrekte Verdrahtung: der Speicher nimmt am Kreislauf teil.
    // Hier ist der Heizkreisrücklauf wärmer als der Speicher → er wird geladen.
    expect(a.result[a.result.length - 1].returnTemp).toBeGreaterThan(45);
    expect(a.balance!.bufferStorageWh).toBeGreaterThan(100);
    expect(a.result[a.result.length - 1].buffer!.topTemp).toBeGreaterThan(45);

    // Fehlverdrahtung: Puffer bleibt unbeteiligt (nur Eigenverluste, Warnung im UI)
    expect(b.balance!.bufferStorageWh).toBeLessThan(0);
    expect(Math.abs(b.balance!.bufferStorageWh)).toBeLessThan(100);
    expect(b.result[b.result.length - 1].buffer!.topTemp).toBeCloseTo(45, 0);
  });

  it('Puffer entlädt in den Heizkreis, wenn der Erzeuger gesperrt ist', () => {
    const { nodes, edges } = makeSeriesLoop({ bufferInitTemp: 70, lockout: true });
    const { result, balance, error } = runSimulation(nodes, edges, params);
    expect(error).toBeUndefined();
    expect(balance!.generatorHeatWh).toBe(0);

    const first = result[1];
    const last = result[result.length - 1];
    // Der Puffer speist den Kreis: VL liegt über der Heizkreisrücklauftemperatur
    expect(first.supplyTemp).toBeGreaterThan(first.returnTemp);
    // Speicher wird entladen
    expect(balance!.bufferStorageWh).toBeLessThan(0);
    expect(last.buffer!.topTemp).toBeLessThan(70);
    // Räume werden trotzdem warm
    expect(last.radiators[0].heatW).toBeGreaterThan(0);
  });
});

// ── Energiebilanz ────────────────────────────────────────────────────────────

describe('Reihenpuffer – Wasserbilanz', () => {
  it('schließt eng (Erzeuger = Heizkörper + Pufferverlust + Puffer-ΔE)', () => {
    const { nodes, edges } = makeSeriesLoop();
    const { balance, error } = runSimulation(nodes, edges, params);
    expect(error).toBeUndefined();
    const b = balance!;
    expect(b.generatorHeatWh).toBeGreaterThan(0);
    expect(b.radiatorHeatWh).toBeGreaterThan(0);
    const residualRatio = Math.abs(b.waterSideResidualWh) / Math.max(1, b.generatorHeatWh);
    expect(residualRatio).toBeLessThan(0.05);
  });

  it('Raumseite bleibt geschlossen', () => {
    const { nodes, edges } = makeSeriesLoop();
    const { balance } = runSimulation(nodes, edges, params);
    const b = balance!;
    expect(Math.abs(b.roomSideResidualWh)).toBeLessThan(Math.max(5, b.radiatorHeatWh * 0.02));
  });
});
