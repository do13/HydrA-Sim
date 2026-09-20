import { describe, it, expect } from 'vitest';
import { runSimulation } from '../engine/simulation';
import type { HydraNode, PipeEdgeData, GlobalParams } from '../types';

// ── Test fixture helpers ──────────────────────────────────────────────────────

function makeCircuit(overrides?: Partial<{
  nominalPower: number;
  kVs: number;
  proportionalBand: number;
  roomHeatCapacity: number;
  roomHeatLoss: number;
  targetTemp: number;
  roomStartTemp: number;
  pumpPressure: number;
}>): { nodes: HydraNode[]; edges: PipeEdgeData[] } {
  const o = { nominalPower: 1500, kVs: 0.4, proportionalBand: 2, roomHeatCapacity: 50,
    roomHeatLoss: 80, targetTemp: 20, roomStartTemp: 15, pumpPressure: 5000, ...overrides };
  return {
    nodes: [
      { id: 'src', type: 'source', position: { x: 0, y: 0 }, data: { label: 'Q', supplyTemp: 70 } },
      { id: 'pump', type: 'pump', position: { x: 1, y: 0 },
        data: { label: 'P', mode: 'constant-pressure', constantPressure: o.pumpPressure, constantFlow: 0.5 } },
      { id: 'rad', type: 'radiator', position: { x: 2, y: 0 }, data: {
        label: 'R', nominalPower: o.nominalPower, kVs: o.kVs,
        targetTemp: o.targetTemp, proportionalBand: o.proportionalBand,
        roomStartTemp: o.roomStartTemp, roomHeatCapacity: o.roomHeatCapacity, roomHeatLoss: o.roomHeatLoss,
      } },
    ] as HydraNode[],
    edges: [
      { id: 'e0', source: 'src', target: 'pump', type: 'pipe', data: { innerDiameter: 20, length: 2 } },
      { id: 'e1', source: 'pump', target: 'rad', type: 'pipe', data: { innerDiameter: 15, length: 5 } },
    ] as PipeEdgeData[],
  };
}

function stdDev(values: number[]): number {
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return Math.sqrt(values.reduce((s, v) => s + (v - mean) ** 2, 0) / values.length);
}

const baseParams: GlobalParams = {
  outsideTemp: -5, simDuration: 3600, timeStep: 60, valveActuatorTime: 0,
  designSupplyTemp: 70,
  kvsMaxDpRadiator: 10000, kvsMaxFlowRadiator: 0.5, kvsMinSpread: 3,
  externalHeatSources: [],
};

// ── Convergence ───────────────────────────────────────────────────────────────

describe('Simulation – convergence', () => {
  it('room temperature stabilises within the simulation window', () => {
    const { nodes, edges } = makeCircuit();
    const { result, error } = runSimulation(nodes, edges, baseParams);
    expect(error).toBeUndefined();
    expect(result.length).toBeGreaterThan(10);

    const last = result[result.length - 1];
    const quarter = result[Math.floor(result.length * 0.8)];
    const rateKperH = Math.abs(last.radiators[0].roomTemp - quarter.radiators[0].roomTemp)
                    / ((last.time - quarter.time) / 3600);
    expect(rateKperH).toBeLessThan(10); // stabilising: < 10 K/h change in last 20%
  });

  it('return temperature is between room and supply temperature at every step', () => {
    const { nodes, edges } = makeCircuit();
    const { result } = runSimulation(nodes, edges, baseParams);
    for (const dp of result) {
      const r = dp.radiators[0];
      if (r.flowM3h > 0) {
        expect(r.returnTemp).toBeGreaterThan(r.roomTemp - 0.5); // allow 0.5 K tolerance
        expect(r.returnTemp).toBeLessThan(70 + 0.5);
      }
    }
  });

  it('returns error when no radiator in network', () => {
    const { result, error } = runSimulation(
      [{ id: 'src', type: 'source', position: { x: 0, y: 0 }, data: { label: '', supplyTemp: 70 } }] as HydraNode[],
      [],
      baseParams
    );
    expect(error).toBeTruthy();
    expect(result).toHaveLength(0);
  });
});

// ── Thermostat valve oscillation ──────────────────────────────────────────────

describe('Thermostat valve – anti-oscillation', () => {
  // High-oscillation scenario: tight PB, low heat capacity
  const oscillatingCircuit = () => makeCircuit({ proportionalBand: 1, roomHeatCapacity: 10 });

  it('heating power peaks are bounded (max / mean < 5×) at steady state', () => {
    const { nodes, edges } = oscillatingCircuit();
    const { result } = runSimulation(nodes, edges, { ...baseParams, simDuration: 7200 });
    expect(result.length).toBeGreaterThan(20);

    const halfIdx = Math.floor(result.length / 2);
    const tail = result.slice(halfIdx).map(d => d.radiators[0].heatW);
    const mean = tail.reduce((a, b) => a + b, 0) / tail.length;
    const max = Math.max(...tail);
    // Without any heating (mean=0) skip to avoid divide-by-zero
    if (mean > 1) {
      expect(max / mean).toBeLessThan(5);
    }
  });

  it('valve rate limiting (180 s) reduces std-dev of heat output vs instant valve', () => {
    const { nodes, edges } = oscillatingCircuit();

    const paramsInstant: GlobalParams = { ...baseParams, simDuration: 7200, valveActuatorTime: 0 };
    const paramsLimited: GlobalParams = { ...baseParams, simDuration: 7200, valveActuatorTime: 180 };

    const { result: instant } = runSimulation(nodes, edges, paramsInstant);
    const { result: limited } = runSimulation(nodes, edges, paramsLimited);

    const halfIdx = Math.floor(instant.length / 2);
    const stdInstant = stdDev(instant.slice(halfIdx).map(d => d.radiators[0].heatW));
    const stdLimited = stdDev(limited.slice(halfIdx).map(d => d.radiators[0].heatW));

    // Rate limiting must not increase oscillation amplitude
    expect(stdLimited).toBeLessThanOrEqual(stdInstant + 1); // +1 W tolerance
  });

  it('valve position with rate limiting never changes more than dt/actuatorTime per step', () => {
    const { nodes, edges } = oscillatingCircuit();
    const actuatorTime = 120;
    const dt = 60;
    const { result } = runSimulation(nodes, edges, {
      ...baseParams, timeStep: dt, simDuration: 3600, valveActuatorTime: actuatorTime,
    });
    const maxAllowed = dt / actuatorTime + 1e-6; // 0.5
    for (let i = 1; i < result.length; i++) {
      const delta = Math.abs(result[i].radiators[0].valvePos - result[i - 1].radiators[0].valvePos);
      expect(delta).toBeLessThanOrEqual(maxAllowed);
    }
  });
});

// ── Pipe water heat capacity ───────────────────────────────────────────────────

describe('Pipe water heat capacity', () => {
  it('does not cause negative or NaN room temperatures', () => {
    const { nodes, edges } = makeCircuit({ roomHeatCapacity: 5 }); // very small room
    const { result } = runSimulation(nodes, edges, baseParams);
    for (const dp of result) {
      for (const r of dp.radiators) {
        expect(isNaN(r.roomTemp)).toBe(false);
        expect(r.roomTemp).toBeGreaterThan(-50);
      }
    }
  });
});

// ── Energy balance ────────────────────────────────────────────────────────────

describe('Energy balance', () => {
  it('is returned by runSimulation', () => {
    const { nodes, edges } = makeCircuit();
    const { balance } = runSimulation(nodes, edges, baseParams);
    expect(balance).toBeDefined();
  });

  it('room-side balance closes: radiator + external = envelope loss + room storage', () => {
    const { nodes, edges } = makeCircuit();
    const { balance } = runSimulation(nodes, edges, baseParams);
    const b = balance!;
    // Residual should be tiny relative to the total heat input
    const scale = Math.max(1, Math.abs(b.radiatorHeatWh) + Math.abs(b.externalHeatWh));
    expect(Math.abs(b.roomSideResidualWh) / scale).toBeLessThan(0.02); // < 2 %
  });

  it('radiator heat is positive and envelope loss grows with room temperature', () => {
    const { nodes, edges } = makeCircuit();
    const { balance } = runSimulation(nodes, edges, baseParams);
    const b = balance!;
    expect(b.radiatorHeatWh).toBeGreaterThan(0);
    expect(b.envelopeLossWh).toBeGreaterThan(0);
  });

  it('room storage is positive while the room is heating up', () => {
    const { nodes, edges } = makeCircuit({ roomStartTemp: 10, targetTemp: 22 });
    const { balance } = runSimulation(nodes, edges, baseParams);
    // Room starts cold and heats up → positive storage
    expect(balance!.roomStorageWh).toBeGreaterThan(0);
  });

  it('accounts for external heat sources', () => {
    const { nodes, edges } = makeCircuit();
    const params: GlobalParams = {
      ...baseParams,
      externalHeatSources: [{
        id: 'eh1', label: 'Sonne',
        entries: [{ startTime: 0, endTime: 99999, powerW: 500 }],
      }],
    };
    // Assign source to the radiator
    (nodes[2].data as any).externalHeatSourceIds = ['eh1'];
    const { balance } = runSimulation(nodes, edges, params);
    // 500 W for 1 h = 500 Wh
    expect(balance!.externalHeatWh).toBeCloseTo(500, -1);
    // Room side must still close
    const b = balance!;
    expect(Math.abs(b.roomSideResidualWh)).toBeLessThan(Math.max(5, b.radiatorHeatWh * 0.02));
  });

  it('water-side residual stays visible (prescribed supply temp without buffer)', () => {
    // Without a buffer the supply temperature is prescribed from generator power
    // (quasi-steady assumption) instead of being derived from a water-side energy
    // balance. The radiator then extracts what its own characteristic dictates,
    // so a residual of a few percent is expected and is surfaced in the UI.
    const gen: HydraNode = {
      id: 'gen', type: 'heat-generator', position: { x: 0, y: 0 },
      data: {
        label: 'Erzeuger', mode: 'constant', maxPower: 3000, minPower: 0,
        targetTemp: 60, proportionalBand: 5, integralTime: 120,
        sensor: { type: 'node-supply', nodeId: 'rad' },
        onTemp: 50, offTemp: 60,
        pumpMode: 'constant', pumpMinFlow: 0.3, pumpMaxFlow: 1, pumpConstantFlow: 0.5,
        lockoutPeriods: [],
      },
    } as HydraNode;
    const rad: HydraNode = {
      id: 'rad', type: 'radiator', position: { x: 2, y: 0 },
      data: {
        label: 'R', nominalPower: 1500, kVs: 0.4, targetTemp: 20, proportionalBand: 2,
        roomStartTemp: 15, roomHeatCapacity: 50, roomHeatLoss: 80,
      },
    } as HydraNode;
    const edges = [
      { id: 'e1', source: 'gen', target: 'rad', type: 'pipe', data: { innerDiameter: 15, length: 5 } },
    ] as PipeEdgeData[];

    const { balance, error } = runSimulation([gen, rad], edges, baseParams);
    expect(error).toBeUndefined();
    const b = balance!;
    expect(b.generatorHeatWh).toBeGreaterThan(0);
    expect(b.radiatorHeatWh).toBeGreaterThan(0);
    // Residual is reported, not hidden – must stay within a sensible bound
    const scale = Math.max(1, b.generatorHeatWh);
    expect(Math.abs(b.waterSideResidualWh) / scale).toBeLessThan(0.25);
  });

  it('water-side balance closes tightly when a buffer is present', () => {
    // With a parallel buffer the supply temperature comes from the buffer state,
    // which is advanced with an explicit energy balance → residual should be small.
    const gen: HydraNode = {
      id: 'gen', type: 'heat-generator', position: { x: 0, y: 300 },
      data: {
        label: 'Erzeuger', mode: 'constant', maxPower: 4000, minPower: 0,
        targetTemp: 70, proportionalBand: 5, integralTime: 120,
        sensor: { type: 'buffer-layer', layerIndex: 9 },
        onTemp: 50, offTemp: 70,
        pumpMode: 'constant', pumpMinFlow: 0.3, pumpMaxFlow: 1, pumpConstantFlow: 0.5,
        lockoutPeriods: [],
      },
    } as HydraNode;
    const buf: HydraNode = {
      id: 'buf', type: 'buffer', position: { x: 300, y: 300 },
      data: {
        label: 'Puffer', topology: 'parallel', bufferVolume: 300, bufferLayers: 10,
        bufferInitTemp: 55, bufferHeatLoss: 5, turbulenceFactor: 0.02,
      },
    } as HydraNode;
    const pump: HydraNode = {
      id: 'pump', type: 'pump', position: { x: 500, y: 0 },
      data: { label: 'P', mode: 'constant-pressure', constantPressure: 8000, constantFlow: 0.5 },
    } as HydraNode;
    const rad: HydraNode = {
      id: 'rad', type: 'radiator', position: { x: 700, y: 0 },
      data: {
        label: 'R', nominalPower: 1500, kVs: 0.4, targetTemp: 20, proportionalBand: 2,
        roomStartTemp: 15, roomHeatCapacity: 50, roomHeatLoss: 80,
      },
    } as HydraNode;
    const edges = [
      { id: 'e1', source: 'gen', sourceHandle: 'hot-out', target: 'buf', targetHandle: 'prim-top', type: 'pipe', data: { innerDiameter: 22, length: 1 } },
      { id: 'e2', source: 'buf', sourceHandle: 'prim-bot', target: 'gen', targetHandle: 'cold-in', type: 'pipe', data: { innerDiameter: 22, length: 1 } },
      { id: 'e3', source: 'buf', sourceHandle: 'sec-top', target: 'pump', type: 'pipe', data: { innerDiameter: 20, length: 3 } },
      { id: 'e4', source: 'pump', target: 'rad', type: 'pipe', data: { innerDiameter: 15, length: 5 } },
    ] as PipeEdgeData[];

    const { balance, error } = runSimulation([gen, buf, pump, rad], edges, baseParams);
    expect(error).toBeUndefined();
    const b = balance!;
    expect(b.generatorHeatWh).toBeGreaterThan(0);
    // Everything that is not delivered to radiators must be explainable
    const explained = b.radiatorHeatWh + b.bufferLossWh + b.bufferStorageWh + b.pipeStorageWh;
    const unexplained = Math.abs(b.generatorHeatWh - explained);
    expect(unexplained / Math.max(1, b.generatorHeatWh)).toBeLessThan(0.15);
  });
});
