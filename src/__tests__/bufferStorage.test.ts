import { describe, it, expect } from 'vitest';
import {
  stepBuffer, generatorOutletTemp, generatorOnOffPower,
  computeVariablePower, isLockoutActive, computePrimaryFlow,
  stepBufferSeries,
} from '../engine/bufferStorage';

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

// ── I controller (computeVariablePower) ─────────────────────────────────────

describe('computeVariablePower – reiner I-Regler', () => {
  const Ti   = 120;   // s
  const maxP = 8000;  // W
  const minP = 0;
  const dt   = 60;    // s

  it('ohne aufintegrierten Fehler ist die Leistung 0 (kein P-Anteil)', () => {
    const { power } = computeVariablePower(30, 65, Ti, maxP, minP, 0, dt);
    expect(power).toBe(0);
  });

  it('erreicht volle Leistung, sobald der Fehler aufintegriert ist', () => {
    // 35 K Abweichung: ein Schritt mit 60 s ergibt Integral 2100 K·s
    const first = computeVariablePower(30, 65, Ti, maxP, minP, 0, dt);
    expect(first.newIntegral).toBeCloseTo(35 * dt, 9);
    const second = computeVariablePower(30, 65, Ti, maxP, minP, first.newIntegral, dt);
    expect(second.power).toBe(maxP);
  });

  it('Integralzeit bestimmt die Anstiegsgeschwindigkeit (1 K → 100 % in Ti)', () => {
    // 1 K Abweichung: nach Ti Sekunden ist die Leistung auf Maximum gelaufen
    let integral = 0;
    for (let t = 0; t < Ti; t += dt) {
      integral = computeVariablePower(64, 65, Ti, maxP, minP, integral, dt).newIntegral;
    }
    const { power } = computeVariablePower(64, 65, Ti, maxP, minP, integral, dt);
    expect(power).toBe(maxP);
  });

  it('anti-windup: Integral wächst nicht weiter, wenn die Leistung gesättigt ist', () => {
    let integral = 0;
    for (let i = 0; i < 20; i++) {
      const r = computeVariablePower(20, 65, Ti, maxP, minP, integral, dt);
      integral = r.newIntegral;
    }
    const integralAfter20 = integral;
    for (let i = 0; i < 20; i++) {
      const r = computeVariablePower(20, 65, Ti, maxP, minP, integral, dt);
      integral = r.newIntegral;
    }
    expect(integral).toBeCloseTo(integralAfter20, 0);
  });

  it('minPower wird nicht unterschritten', () => {
    const minPower = 2000;
    const { power } = computeVariablePower(65, 65, Ti, maxP, minPower, 0, dt);
    expect(power).toBe(minPower);
  });

  it('returns numeric newIntegral', () => {
    const { newIntegral } = computeVariablePower(60, 65, Ti, maxP, minP, 0, dt);
    expect(isNaN(newIntegral)).toBe(false);
  });

  // ── Schrittbegrenzung (Slew Rate) ──────────────────────────────────────────

  describe('Schrittbegrenzung je 60 s', () => {
    const demandHuge = 1e6;            // Integral so groß, dass der Regler Volllast fordert
    const limit30 = { prevPower: 0, maxStepPercentPerMin: 30 }; // 30 % von 8000 W = 2400 W/min

    it('deckelt die Änderung unabhängig vom Regelfehler', () => {
      const { power } = computeVariablePower(5, 65, Ti, maxP, minP, demandHuge, dt, limit30);
      expect(power).toBeCloseTo(2400, 6);
    });

    it('rampt von der zuletzt gefahrenen Leistung weiter', () => {
      const { power } = computeVariablePower(5, 65, Ti, maxP, minP, demandHuge, dt, {
        prevPower: 2400, maxStepPercentPerMin: 30,
      });
      expect(power).toBeCloseTo(4800, 6);
    });

    it('skaliert mit dem Zeitschritt', () => {
      const { power } = computeVariablePower(5, 65, Ti, maxP, minP, demandHuge, 30, limit30);
      expect(power).toBeCloseTo(1200, 6);
    });

    it('bremst auch eine fallende Leistung', () => {
      const { power } = computeVariablePower(80, 65, Ti, maxP, minP, 0, dt, {
        prevPower: maxP, maxStepPercentPerMin: 30,
      });
      expect(power).toBeCloseTo(maxP - 2400, 6);
    });

    it('0 = Begrenzung aus', () => {
      const { power } = computeVariablePower(5, 65, Ti, maxP, minP, demandHuge, dt, {
        prevPower: 0, maxStepPercentPerMin: 0,
      });
      expect(power).toBe(maxP);
    });

    it('Anti-Windup: Integrator friert während der Rampe ein', () => {
      const r = computeVariablePower(5, 65, Ti, maxP, minP, demandHuge, dt, limit30);
      expect(r.newIntegral).toBe(demandHuge);
    });

    it('Bezugswert ist auf den Stellbereich begrenzt (nach Abtauen kein Kühlen)', () => {
      // Vorher lief der Erzeuger mit negativer Leistung (Abtau-Entzug), Integral ist 0:
      // der Regler darf nicht ins Negative rampen, sondern beginnt bei der Untergrenze.
      const { power } = computeVariablePower(65, 65, Ti, maxP, minP, 0, dt, {
        prevPower: -3000, maxStepPercentPerMin: 30,
      });
      expect(power).toBe(0);
    });

    it('hält die Grenze über eine ganze Rampe ein und erreicht Volllast', () => {
      let integral = 0;
      let power = 0;
      for (let i = 0; i < 10; i++) {
        const r = computeVariablePower(5, 65, Ti, maxP, minP, integral, dt, {
          prevPower: power, maxStepPercentPerMin: 30,
        });
        expect(r.power).toBeGreaterThanOrEqual(power);          // Rampe nach oben
        expect(r.power - power).toBeLessThanOrEqual(2400 + 1e-6);
        power = r.power;
        integral = r.newIntegral;
      }
      // 30 %/min ⇒ nach 4 Schritten (4 min) ist die Maximalleistung erreicht
      expect(power).toBe(maxP);
    });
  });
});

// ── Lockout periods ───────────────────────────────────────────────────────────

describe('isLockoutActive', () => {
  const periods = [
    { startTime: 7200,  endTime: 10800 }, // 2h–3h
    { startTime: 21600, endTime: 25200 }, // 6h–7h
  ];

  it('active during a lockout window', () => {
    expect(isLockoutActive(periods, 7200)).toBe(true);
    expect(isLockoutActive(periods, 9000)).toBe(true);
    expect(isLockoutActive(periods, 10799)).toBe(true);
  });

  it('inactive exactly at end time (exclusive)', () => {
    expect(isLockoutActive(periods, 10800)).toBe(false);
  });

  it('inactive before any window', () => {
    expect(isLockoutActive(periods, 0)).toBe(false);
    expect(isLockoutActive(periods, 7199)).toBe(false);
  });

  it('inactive between windows', () => {
    expect(isLockoutActive(periods, 14400)).toBe(false);
  });

  it('inactive with empty periods list', () => {
    expect(isLockoutActive([], 5000)).toBe(false);
  });
});

// ── computePrimaryFlow ────────────────────────────────────────────────────────

describe('computePrimaryFlow', () => {
  it('constant mode returns pumpConstantFlow', () => {
    expect(computePrimaryFlow('constant', 5000, 8000, 0, 0.3, 1.0, 0.6, 0.5)).toBe(0.6);
  });

  it('follow-secondary returns secondaryFlowM3h', () => {
    expect(computePrimaryFlow('follow-secondary', 5000, 8000, 0, 0.3, 1.0, 0.6, 0.45)).toBe(0.45);
  });

  it('pressure modes return secondaryFlowM3h (hydraulic solve provides flow)', () => {
    expect(computePrimaryFlow('constant-pressure', 5000, 8000, 0, 0.3, 1.0, 0.6, 0.38)).toBe(0.38);
    expect(computePrimaryFlow('proportional-pressure', 5000, 8000, 0, 0.3, 1.0, 0.6, 0.42)).toBe(0.42);
  });

  it('proportional mode interpolates between min and max flow', () => {
    // At 50% power: flow = 0.3 + 0.5*(1.0-0.3) = 0.65
    const flow = computePrimaryFlow('proportional', 4000, 8000, 0, 0.3, 1.0, 0.6, 0.5);
    expect(flow).toBeCloseTo(0.65, 2);
  });

  it('proportional mode at max power returns pumpMaxFlow', () => {
    const flow = computePrimaryFlow('proportional', 8000, 8000, 0, 0.3, 1.0, 0.6, 0.5);
    expect(flow).toBeCloseTo(1.0, 2);
  });

  it('proportional mode at min power returns pumpMinFlow', () => {
    const flow = computePrimaryFlow('proportional', 0, 8000, 0, 0.3, 1.0, 0.6, 0.5);
    expect(flow).toBeCloseTo(0.3, 2);
  });
});

// ── Series-return buffer ──────────────────────────────────────────────────────

describe('stepBufferSeries', () => {
  const cfg = {
    volume: 0.1,     // 100 L
    nLayers: 5,
    diameter: 0.35,
    heatLossUA: 2,
    ambientTemp: 20,
    turbulenceFactor: 0.02,
  };

  it('cold return cools top layer over time', () => {
    const T = [40, 50, 60, 65, 70];
    const T_top_before = T[4];
    stepBufferSeries(T, 0.5 / 3600, 30, 300, cfg); // cold return 30°C
    expect(T[4]).toBeLessThan(T_top_before); // top should cool
  });

  it('warm return heats bottom layer over time', () => {
    const T = [30, 35, 40, 45, 50];
    const T_bot_before = T[0];
    stepBufferSeries(T, 0.5 / 3600, 60, 300, cfg); // warm return 60°C
    expect(T[0]).toBeGreaterThan(T_bot_before);
  });

  it('does not produce NaN', () => {
    const T = [40, 45, 50, 55, 60];
    for (let i = 0; i < 20; i++) {
      stepBufferSeries(T, 0.3 / 3600, 35, 60, cfg);
    }
    T.forEach(v => expect(isNaN(v)).toBe(false));
  });
});

