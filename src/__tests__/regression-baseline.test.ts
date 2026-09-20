import { describe, it, expect } from 'vitest';
import { measureNet, regressionNets } from './helpers/networks';
import baseline from './fixtures/legacy-baseline.json';

/**
 * Regressions-Orakel: friert die Zahlen der Beispielnetze ein.
 *
 * Zweck: Der Umbau auf VL/RL-Rollen (Phase 15) darf das Verhalten bestehender
 * Netzwerke nicht verändern. Legacy-Kanten ohne typisierte Anschlüsse bleiben
 * `rail = 'both'` (wie bisher: eine Kante = VL + RL, Länge doppelt).
 */
describe('Regression – Beispielnetze bleiben zahlenmäßig identisch', () => {
  const REL_TOL = 1e-9;
  const ABS_TOL = 1e-9;

  function compare(actual: unknown, expected: unknown, path: string, problems: string[]) {
    if (typeof expected === 'number' && typeof actual === 'number') {
      const tolerance = Math.max(ABS_TOL, Math.abs(expected) * REL_TOL);
      if (Math.abs(actual - expected) > tolerance) {
        problems.push(`${path}: ${actual} ≠ ${expected} (Δ=${(actual - expected).toExponential(3)})`);
      }
      return;
    }
    if (expected === null || actual === null || typeof expected !== 'object') {
      if (actual !== expected) problems.push(`${path}: ${String(actual)} ≠ ${String(expected)}`);
      return;
    }
    if (Array.isArray(expected)) {
      const act = actual as unknown[];
      if (act.length !== expected.length) {
        problems.push(`${path}: Länge ${act.length} ≠ ${expected.length}`);
        return;
      }
      expected.forEach((v, i) => compare(act[i], v, `${path}[${i}]`, problems));
      return;
    }
    const exp = expected as Record<string, unknown>;
    const act = actual as Record<string, unknown>;
    for (const key of Object.keys(exp)) {
      if (!(key in act)) { problems.push(`${path}.${key}: fehlt`); continue; }
      compare(act[key], exp[key], `${path}.${key}`, problems);
    }
    for (const key of Object.keys(act)) {
      if (!(key in exp)) problems.push(`${path}.${key}: unerwartet`);
    }
  }

  for (const [name, net] of Object.entries(regressionNets)) {
    it(`${name} – Hydraulik und Simulation unverändert`, () => {
      const expected = (baseline as Record<string, unknown>)[name];
      expect(expected).toBeDefined();
      const problems: string[] = [];
      compare(measureNet(net), expected, name, problems);
      expect(problems.join('\n')).toBe('');
    });
  }
});
