import { describe, it, expect } from 'vitest';
import { computeRadiatorHeat, computeEquilibriumRoomTemp, designHeatLoadW } from '../engine/thermodynamics';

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

describe('computeRadiatorHeat – Heizflächenexponent n', () => {
  it('defaults to the standard exponent n = 1.3', () => {
    const withDefault = computeRadiatorHeat(0.15, 60, 20, 1500);
    const withExplicit = computeRadiatorHeat(0.15, 60, 20, 1500, 1.3);
    expect(withDefault.heatW).toBe(withExplicit.heatW);
    expect(withDefault.returnTemp).toBe(withExplicit.returnTemp);
  });

  it('keeps the nominal point (75/65/20) nearly independent of n', () => {
    // At norm conditions Δt_log = 49.83 K ⇒ (Δt/Δt_norm)^n = 1 for every n
    for (const n of [1.1, 1.3, 1.5]) {
      const { heatW } = computeRadiatorHeat(0.0883, 75, 20, 1000, n);
      expect(heatW).toBeGreaterThan(0.9 * 1000);
      expect(heatW).toBeLessThan(1.1 * 1000);
    }
  });

  it('lower n yields higher heat output below norm conditions', () => {
    // Supply 60 °C ⇒ Δt_log < 49.83 K, where a flatter curve delivers more
    const args = [0.15, 60, 20, 1500] as const;
    const q10 = computeRadiatorHeat(...args, 1.0).heatW;
    const q13 = computeRadiatorHeat(...args, 1.3).heatW;
    const q16 = computeRadiatorHeat(...args, 1.6).heatW;
    expect(q10).toBeGreaterThan(q13);
    expect(q13).toBeGreaterThan(q16);
  });
});

describe('computeEquilibriumRoomTemp – Gleichgewichtstemperatur', () => {
  const condition = {
    flowM3h: 0.15, supplyTemp: 55, outsideTemp: -10,
    nominalPower: 1500, roomHeatLoss: 60, // W/K
  };

  // Die Gleichgewichtstemperatur wird über eine Wärmeleistungs-Funktion
  // Q(T_Raum) gelöst. Hier mit **konstantem** Volumenstrom (Ventil als fix
  // angenommen) – die Ventilstellung selbst prüft `valveInserts.test.ts`.
  const heatAtFlow = (flowM3h: number, exponent = 1.3) =>
    (roomTemp: number) => computeRadiatorHeat(flowM3h, condition.supplyTemp, roomTemp, condition.nominalPower, exponent).heatW;

  it('is the temperature where heat output equals room heat loss', () => {
    const { flowM3h, supplyTemp, outsideTemp, nominalPower, roomHeatLoss } = condition;
    const tEq = computeEquilibriumRoomTemp(heatAtFlow(flowM3h), outsideTemp, roomHeatLoss);
    const heatAtEq = computeRadiatorHeat(flowM3h, supplyTemp, tEq, nominalPower).heatW;
    const lossAtEq = roomHeatLoss * (tEq - outsideTemp);
    expect(heatAtEq).toBeCloseTo(lossAtEq, -1); // within ~5 W
    // Below the equilibrium the radiator wins, above it the room cools down
    const heatBelow = computeRadiatorHeat(flowM3h, supplyTemp, tEq - 2, nominalPower).heatW;
    const heatAbove = computeRadiatorHeat(flowM3h, supplyTemp, tEq + 2, nominalPower).heatW;
    expect(heatBelow - roomHeatLoss * (tEq - 2 - outsideTemp)).toBeGreaterThan(0);
    expect(heatAbove - roomHeatLoss * (tEq + 2 - outsideTemp)).toBeLessThan(0);
  });

  it('lies between outside temperature and supply temperature', () => {
    const { supplyTemp, outsideTemp, roomHeatLoss } = condition;
    const tEq = computeEquilibriumRoomTemp(heatAtFlow(condition.flowM3h), outsideTemp, roomHeatLoss);
    expect(tEq).toBeGreaterThan(outsideTemp);
    expect(tEq).toBeLessThan(supplyTemp);
  });

  it('rises with increasing flow', () => {
    const { outsideTemp, roomHeatLoss } = condition;
    const low = computeEquilibriumRoomTemp(heatAtFlow(0.02), outsideTemp, roomHeatLoss);
    const mid = computeEquilibriumRoomTemp(heatAtFlow(0.08), outsideTemp, roomHeatLoss);
    const high = computeEquilibriumRoomTemp(heatAtFlow(0.4), outsideTemp, roomHeatLoss);
    expect(mid).toBeGreaterThan(low);
    expect(high).toBeGreaterThan(mid);
  });

  it('falls with a higher radiator exponent (less output at reduced temperatures)', () => {
    const { flowM3h, outsideTemp, roomHeatLoss } = condition;
    const tFlat = computeEquilibriumRoomTemp(heatAtFlow(flowM3h, 1.0), outsideTemp, roomHeatLoss);
    const tStd = computeEquilibriumRoomTemp(heatAtFlow(flowM3h, 1.3), outsideTemp, roomHeatLoss);
    const tSteep = computeEquilibriumRoomTemp(heatAtFlow(flowM3h, 2.0), outsideTemp, roomHeatLoss);
    expect(tStd).toBeLessThan(tFlat);
    expect(tSteep).toBeLessThan(tStd);
    expect(tFlat - tSteep).toBeGreaterThan(0.5);
  });

  it('returns outside temperature without heat loss or without heat output', () => {
    const { outsideTemp, roomHeatLoss } = condition;
    expect(computeEquilibriumRoomTemp(heatAtFlow(condition.flowM3h), outsideTemp, 0)).toBe(outsideTemp);
    // Kein Volumenstrom → keine Wärmeabgabe → Raum bleibt auf Außentemperatur
    expect(computeEquilibriumRoomTemp(heatAtFlow(0), outsideTemp, roomHeatLoss)).toBe(outsideTemp);
  });
});

describe('designHeatLoadW – Heizlast des Raums', () => {
  it('ist Wärmeabfluss × (T_Ziel − T_außen)', () => {
    expect(designHeatLoadW(15, 20, -5)).toBe(375);   // 15 W/K · 25 K
    expect(designHeatLoadW(50, 21, -10)).toBe(1550);
    expect(designHeatLoadW(12, 20, -5)).toBe(300);
  });

  it('wird ohne Temperaturdifferenz nicht negativ', () => {
    expect(designHeatLoadW(50, 20, 20)).toBe(0);
    expect(designHeatLoadW(50, 18, 20)).toBe(0);
  });

  it('ist die Umkehrung der Umrechnung Heizlast → Wärmeabfluss', () => {
    // Eingabe einer Heizlast rechnet in den Wärmeabfluss um: Û = Q / ΔT
    const deltaT = 20 - (-5);
    const u = 1500 / deltaT;
    expect(designHeatLoadW(u, 20, -5)).toBeCloseTo(1500, 9);
  });
});
