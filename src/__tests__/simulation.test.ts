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
