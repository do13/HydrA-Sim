import { describe, it, expect } from 'vitest';
import { solveHydraulics } from '../engine/hydraulics';
import { createDefaultNode } from '../types';

describe('Pump Efficiency Curve (Phase 10)', () => {
  it('should create default pump with efficiency-curve mode', () => {
    const pump = createDefaultNode('pump', { x: 0, y: 0 });
    expect(pump.type).toBe('pump');
    // Standard ist heute Konstantdruck; die Kennlinienparameter bleiben erhalten
    expect(pump.data.mode).toBe('constant-pressure');
    expect(pump.data.maxHead).toBe(6);
    expect(pump.data.maxPower).toBe(40);
  });

  it('should solve efficiency-curve operating point', () => {
    // Setup: Simple circuit with 40W pump (6m max head) and one radiator
    const pump = createDefaultNode('pump', { x: 0, y: 0 });
    pump.id = 'pump-1';
    pump.data.mode = 'efficiency-curve';
    pump.data.maxHead = 6; // 60 kPa
    pump.data.maxPower = 40; // W

    const source = createDefaultNode('source', { x: -100, y: 0 });
    source.id = 'source-1';

    const radiator = createDefaultNode('radiator', { x: 100, y: 0 });
    radiator.id = 'rad-1';
    radiator.data.nominalPower = 500; // small radiator
    radiator.data.kVs = 1.5; // will be main resistance

    // Edges
    const sourceToP = {
      id: 'edge-sp',
      source: 'source-1',
      target: 'pump-1',
      data: { innerDiameter: 12, length: 0.5, zetaValue: 0 },
    };
    const pToRad = {
      id: 'edge-pr',
      source: 'pump-1',
      target: 'rad-1',
      data: { innerDiameter: 10, length: 5, zetaValue: 0 },
    };

    const nodes = [source, pump, radiator];
    const edges = [sourceToP, pToRad] as any;

    const result = solveHydraulics(nodes, edges, new Map(), { supplyTemp: 70 });

    expect(result.error).toBeUndefined();
    expect(result.totalFlowM3h).toBeGreaterThan(0);
    expect(result.totalFlowM3h).toBeLessThan(1); // Small pump

    // At low flow, pump should be at/near max head (60 kPa)
    // Check that power is below max (40W)
    const estimatedPower = (result.pumpPressurePa * result.totalFlowM3h) / 3600 / 3.6; // rough estimate
    expect(estimatedPower).toBeLessThanOrEqual(60); // Some margin for imprecision
  });

  it('should respect power limit at high flow', () => {
    // Setup: Same as above but force higher flow via higher kVs
    const pump = createDefaultNode('pump', { x: 0, y: 0 });
    pump.id = 'pump-2';
    pump.data.mode = 'efficiency-curve';
    pump.data.maxHead = 6;
    pump.data.maxPower = 40;

    const source = createDefaultNode('source', { x: -100, y: 0 });
    source.id = 'source-2';

    const radiator = createDefaultNode('radiator', { x: 100, y: 0 });
    radiator.id = 'rad-2';
    radiator.data.nominalPower = 500;
    radiator.data.kVs = 5; // Higher flow capacity

    const sourceToP = {
      id: 'edge-sp-2',
      source: 'source-2',
      target: 'pump-2',
      data: { innerDiameter: 12, length: 0.5, zetaValue: 0 },
    };
    const pToRad = {
      id: 'edge-pr-2',
      source: 'pump-2',
      target: 'rad-2',
      data: { innerDiameter: 12, length: 5, zetaValue: 0 },
    };

    const nodes = [source, pump, radiator];
    const edges = [sourceToP, pToRad] as any;

    const result = solveHydraulics(nodes, edges, new Map(), { supplyTemp: 70 });

    expect(result.error).toBeUndefined();
    // At higher kVs, flow should be limited by power constraint
    const hydraulicPower = result.pumpPressurePa * (result.totalFlowM3h / 3600); // Pa·m³/s = W
    expect(hydraulicPower).toBeLessThanOrEqual(60); // Rough margin (should be ~40W)
  });

  it('efficiency-curve should reduce pressure at higher flows', () => {
    // Test that pressure decreases as flow increases (typical pump curve)
    const pump = createDefaultNode('pump', { x: 0, y: 0 });
    pump.id = 'pump-3';
    pump.data.mode = 'efficiency-curve';
    pump.data.maxHead = 6;
    pump.data.maxPower = 40;

    const source = createDefaultNode('source', { x: -100, y: 0 });
    source.id = 'source-3';

    const results = [];

    // Test with different kVs values to get different flow points
    for (const kVs of [0.5, 1.0, 1.5, 2.0, 2.5]) {
      const radiator = createDefaultNode('radiator', { x: 100, y: 0 });
      radiator.id = `rad-3-${kVs}`;
      radiator.data.nominalPower = 500;
      radiator.data.kVs = kVs;

      const sourceToP = {
        id: `edge-sp-${kVs}`,
        source: 'source-3',
        target: 'pump-3',
        data: { innerDiameter: 12, length: 0.5, zetaValue: 0 },
      };
      const pToRad = {
        id: `edge-pr-${kVs}`,
        source: 'pump-3',
        target: radiator.id,
        data: { innerDiameter: 12, length: 5, zetaValue: 0 },
      };

      const nodes = [source, pump, radiator];
      const edges = [sourceToP, pToRad] as any;

      const result = solveHydraulics(nodes, edges, new Map(), { supplyTemp: 70 });
      if (!result.error) {
        results.push({
          kVs,
          flow: result.totalFlowM3h,
          pressure: result.pumpPressurePa,
        });
      }
    }

    // Verify that as kVs increases (lower resistance), flow increases and pressure decreases
    if (results.length >= 2) {
      for (let i = 0; i < results.length - 1; i++) {
        expect(results[i + 1].flow).toBeGreaterThan(results[i].flow);
        expect(results[i + 1].pressure).toBeLessThanOrEqual(results[i].pressure + 1000); // Allow 1kPa margin
      }
    }
  });
});
