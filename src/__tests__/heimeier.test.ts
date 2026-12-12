/**
 * Heimeier-Ventilunterteile: Tabellenwerte aus den Herstellerunterlagen.
 *
 * - V-exact II: Datenblatt 1210-01.483 DE ed. 8 (10/2023)
 * - V-exakt, F-exakt, Standard: Katalog „Thermostat-Ventilunterteile" (01/2010)
 */
import { describe, it, expect } from 'vitest';
import {
  getValveInsert, valveKvsAt, valveFullOpenKvs, valvePresets, designValvePreset, VALVE_INSERTS,
} from '../utils/valveInserts';

const CASES = [
  {
    id: 'HeimeierVexactII', presets: 8,
    k1: [0.049, 0.082, 0.130, 0.215, 0.246, 0.303, 0.335, 0.343],
    k2: [0.049, 0.090, 0.150, 0.265, 0.330, 0.470, 0.590, 0.670],
    kvs: [0.049, 0.102, 0.185, 0.313, 0.420, 0.565, 0.740, 0.860],
  },
  {
    id: 'HeimeierVexakt', presets: 6,
    k1: [0.038, 0.076, 0.126, 0.180, 0.234, 0.262],
    k2: [0.047, 0.098, 0.161, 0.234, 0.364, 0.468],
    kvs: [0.054, 0.104, 0.174, 0.247, 0.459, 0.730],
  },
  {
    id: 'HeimeierFexakt', presets: 6,
    k1: [0.016, 0.038, 0.057, 0.095, 0.141, 0.215],
    k2: [0.017, 0.041, 0.063, 0.111, 0.177, 0.316],
    kvs: [0.017, 0.041, 0.063, 0.114, 0.187, 0.350],
  },
];

describe('Heimeier-Ventilunterteile', () => {
  for (const c of CASES) {
    describe(c.id, () => {
      const v = getValveInsert(c.id)!;

      it('ist in der Datenbank mit der richtigen Stufenzahl', () => {
        expect(VALVE_INSERTS).toContain(v);
        expect(v.presetCount).toBe(c.presets);
        expect(valvePresets(v)).toHaveLength(c.presets);
      });

      it('gibt die Datenblattwerte bei 1 K, 2 K und voll offen exakt zurück', () => {
        for (let p = 1; p <= c.presets; p++) {
          expect(valveKvsAt(v, p, 1)).toBeCloseTo(c.k1[p - 1], 9);
          expect(valveKvsAt(v, p, 2)).toBeCloseTo(c.k2[p - 1], 9);
          expect(valveFullOpenKvs(v, p)).toBeCloseTo(c.kvs[p - 1], 9);
        }
      });

      it('ist monoton in Voreinstellung und Regelabweichung', () => {
        for (let p = 1; p <= c.presets; p++) {
          const row = [0.5, 1, 1.5, 2, 3, 4].map(dev => valveKvsAt(v, p, dev));
          for (let i = 1; i < row.length; i++) expect(row[i]).toBeGreaterThanOrEqual(row[i - 1]);
          if (p > 1) {
            for (const dev of [1, 2, 4]) expect(valveKvsAt(v, p, dev)).toBeGreaterThanOrEqual(valveKvsAt(v, p - 1, dev));
          }
        }
      });
    });
  }

  it('Standard ohne Voreinstellung: kV bei 1 … 3 K und kvs 1,35', () => {
    const v = getValveInsert('HeimeierStandard')!;
    expect(v.presetCount).toBe(1);
    expect([1, 1.5, 2, 2.5, 3].map(d => valveKvsAt(v, 1, d))).toEqual([0.25, 0.37, 0.49, 0.58, 0.66]);
    expect(valveFullOpenKvs(v, 1)).toBeCloseTo(1.35, 9);
  });

  it('Auslegung wählt die kleinste Stufe, die den kV-Bedarf bei 2 K deckt', () => {
    // kV 0,2 bei 2 K: V-exact II Stufe 4 (0,265), V-exakt Stufe 4 (0,234); kV 0,3: beide Stufe 5
    const ii = designValvePreset(getValveInsert('HeimeierVexactII')!, 0.2, 2);
    const alt = designValvePreset(getValveInsert('HeimeierVexakt')!, 0.2, 2);
    expect(ii).toBe(4);
    expect(alt).toBe(4);
    expect(designValvePreset(getValveInsert('HeimeierVexakt')!, 0.3, 2)).toBe(5);
    expect(designValvePreset(getValveInsert('HeimeierVexactII')!, 0.3, 2)).toBe(5);
  });
});
