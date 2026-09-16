import { describe, it, expect } from 'vitest';
import { computeRadiatorHeat } from '../engine/thermodynamics';

// Norm conditions: 75/65/20 °C → Δt_log = 49.83 K
// Required flow for T_RL = 65: Q = Q_norm / (ρ·cp·ΔT) = 1000 / (975·4180·10) = 2.453e-5 m³/s = 0.0883 m³/h

describe('computeRadiatorHeat – EN 442', () => {
  it('returns nominal power at norm conditions (75/65/20)', () => {
    // flow chosen so that return temp converges to ≈ 65 °C
    const { heatW, returnTemp } = computeRadiatorHeat(0.0883, 75, 20, 1000);
    expect(heatW).toBeGreaterThan(900);
    expect(heatW).toBeLessThan(1100);
    expect(returnTemp).toBeGreaterThan(60);
    expect(returnTemp).toBeLessThan(70);
  });

  it('returns 0 W when flow is 0', () => {
    const { heatW } = computeRadiatorHeat(0, 70, 20, 1500);
    expect(heatW).toBe(0);
  });

  it('returns 0 W when supply temp ≤ room temp', () => {
    const { heatW } = computeRadiatorHeat(0.1, 19.9, 20, 1500);
    expect(heatW).toBe(0);
  });

  it('heat output decreases as room temperature rises toward supply temp', () => {
    const flow = 0.2;
    const supply = 70;
    const nom = 1500;
    const { heatW: q20 } = computeRadiatorHeat(flow, supply, 20, nom);
    const { heatW: q35 } = computeRadiatorHeat(flow, supply, 35, nom);
    const { heatW: q55 } = computeRadiatorHeat(flow, supply, 55, nom);
    expect(q20).toBeGreaterThan(q35);
    expect(q35).toBeGreaterThan(q55);
  });

  it('higher flow increases heat output', () => {
    const { heatW: lowFlow } = computeRadiatorHeat(0.05, 70, 20, 1500);
    const { heatW: highFlow } = computeRadiatorHeat(0.5, 70, 20, 1500);
    expect(highFlow).toBeGreaterThan(lowFlow);
  });

  it('return temp is between room temp and supply temp', () => {
    const { returnTemp } = computeRadiatorHeat(0.1, 70, 20, 1000);
    expect(returnTemp).toBeGreaterThan(20);
    expect(returnTemp).toBeLessThan(70);
  });

  it('heat output is bounded by energy balance at very low flow', () => {
    // At near-zero flow the EN 442 formula previously returned ~1200 W (bug)
    const flowM3h = 0.001;
    const { heatW } = computeRadiatorHeat(flowM3h, 70, 20, 1500);
    const m_dot = flowM3h / 3600 * 975;
    const Q_max = m_dot * 4180 * (70 - 20); // strict energy-balance upper bound
    expect(heatW).toBeLessThanOrEqual(Q_max + 1); // 1 W tolerance
    expect(heatW).toBeGreaterThanOrEqual(0);
  });

  it('heat output is monotonically increasing with flow at constant temperatures', () => {
    const flows = [0.01, 0.05, 0.1, 0.3, 0.6];
    const heats = flows.map(f => computeRadiatorHeat(f, 70, 20, 1500).heatW);
    for (let i = 1; i < heats.length; i++) {
      expect(heats[i]).toBeGreaterThanOrEqual(heats[i - 1]);
    }
  });
});
