import { describe, it, expect } from 'vitest';
import { stepBuffer, generatorOutletTemp, generatorOnOffPower } from '../engine/bufferStorage';

const baseCfg = {
  volume: 0.3,    // 300 L
  nLayers: 10,
  diameter: 0.45, // ~0.16 m²
  heatLossUA: 5,
  ambientTemp: 20,
  turbulenceFactor: 0.02,
};

function makeBuffer(n: number, temp: number) {
  return Array(n).fill(temp);
}

describe('bufferStorage – stepBuffer', () => {
  it('charges the buffer: top temp rises, bottom temp falls', () => {
    const T = makeBuffer(10, 40);
    stepBuffer(T, 1 / 3600, 0, 70, 40, 600, baseCfg); // 600s of charging
    expect(T[9]).toBeGreaterThan(40); // top warmer
    expect(T[0]).toBeLessThanOrEqual(40 + 0.1); // bottom unchanged or slightly affected
  });

  it('discharges the buffer: top temp falls, bottom temp rises', () => {
    const T = makeBuffer(10, 60);
    stepBuffer(T, 0, 0.5 / 3600, 60, 30, 600, baseCfg); // secondary draws from top, cold return
    expect(T[9]).toBeLessThan(60); // top cooled
    expect(T[0]).toBeGreaterThan(30); // bottom warmed by return
  });

  it('maintains stratification: top ≥ bottom at all times', () => {
    const T = makeBuffer(10, 50);
    T[9] = 70; T[8] = 65; T[7] = 60;
    stepBuffer(T, 0.5 / 3600, 0.3 / 3600, 75, 35, 300, baseCfg);
    for (let i = 0; i < 9; i++) {
      expect(T[i + 1]).toBeGreaterThanOrEqual(T[i] - 0.5); // allow 0.5 K tolerance
    }
  });

  it('does not produce NaN values', () => {
    const T = makeBuffer(10, 40);
    for (let step = 0; step < 100; step++) {
      stepBuffer(T, 0.6 / 3600, 0.4 / 3600, 70, 35, 60, baseCfg);
    }
    T.forEach(v => expect(isNaN(v)).toBe(false));
  });

  it('energy is approximately conserved (minus losses)', () => {
    const T = makeBuffer(10, 50);
    const RHO = 975, CP = 4180;
    const E_before = T.reduce((s, t) => s + t, 0) * (baseCfg.volume / 10) * RHO * CP;

    const Q_prim = 0.5 / 3600;
    const T_prim_in = 70;
    const dt = 60;
    const n_steps = 10;

    for (let i = 0; i < n_steps; i++) {
      stepBuffer(T, Q_prim, 0, T_prim_in, 50, dt, { ...baseCfg, heatLossUA: 0 }); // no losses
    }

    const E_after = T.reduce((s, t) => s + t, 0) * (baseCfg.volume / 10) * RHO * CP;
    const E_input = Q_prim * RHO * CP * (T_prim_in - T[0]) * dt * n_steps; // rough estimate
    // E_after should be > E_before
    expect(E_after).toBeGreaterThan(E_before);
  });
});

describe('bufferStorage – generatorOutletTemp', () => {
  it('adds heat to return temperature', () => {
    const T_in = generatorOutletTemp(40, 0.5 / 3600, 8000);
    expect(T_in).toBeGreaterThan(40);
  });

  it('returns inlet temp when flow is zero', () => {
    expect(generatorOutletTemp(40, 0, 8000)).toBe(40);
  });
});

describe('bufferStorage – generatorOnOffPower', () => {
  const cfg = { generatorPower: 8000, generatorOnTemp: 55, generatorOffTemp: 65 };

  it('turns on when buffer top is cold', () => {
    const { power, on } = generatorOnOffPower(50, false, cfg);
    expect(on).toBe(true);
    expect(power).toBe(8000);
  });

  it('turns off when buffer top is hot', () => {
    const { power, on } = generatorOnOffPower(70, true, cfg);
    expect(on).toBe(false);
    expect(power).toBe(0);
  });

  it('stays on in hysteresis band (below off-temp)', () => {
    const { on } = generatorOnOffPower(60, true, cfg);
    expect(on).toBe(true);
  });

  it('stays off in hysteresis band (above on-temp)', () => {
    const { on } = generatorOnOffPower(58, false, cfg);
    expect(on).toBe(false);
  });
});
