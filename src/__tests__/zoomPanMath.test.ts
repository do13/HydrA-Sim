import { describe, it, expect } from 'vitest';
import { clampOffset, clampScale, pinchView, zoomAt } from '../components/zoomPanMath';

/** Bildschirmpunkt eines Inhaltspunkts. */
const toScreen = (v: { s: number; x: number; y: number }, c: { x: number; y: number }) => ({ x: c.x * v.s + v.x, y: c.y * v.s + v.y });

describe('zoomPanMath', () => {
  it('zoomAt hält den Inhalt unter dem Fixpunkt', () => {
    const v0 = { s: 1.5, x: -40, y: -10 };
    const p = { x: 200, y: 120 };
    const c = { x: (p.x - v0.x) / v0.s, y: (p.y - v0.y) / v0.s };
    const v = zoomAt(v0, p, 3);
    expect(v.s).toBe(3);
    expect(toScreen(v, c).x).toBeCloseTo(p.x, 9);
    expect(toScreen(v, c).y).toBeCloseTo(p.y, 9);
  });

  it('clampScale und clampOffset halten den Inhalt rahmenfüllend', () => {
    expect(clampScale(0.4, 6)).toBe(1);
    expect(clampScale(9, 6)).toBe(6);
    expect(clampOffset({ s: 2, x: 50, y: -500 }, 400, 300)).toEqual({ s: 2, x: 0, y: -300 });
    expect(clampOffset({ s: 1, x: -20, y: 10 }, 400, 300)).toEqual({ s: 1, x: 0, y: 0 });
  });

  it('pinchView: doppelter Fingerabstand verdoppelt den Maßstab um die Mitte', () => {
    const v0 = { s: 0.5, x: 100, y: 50 };
    const a0 = { x: 300, y: 200 }, b0 = { x: 400, y: 200 };
    const v = pinchView(v0, a0, b0, { x: 250, y: 200 }, { x: 450, y: 200 }, 0.3, 2);
    expect(v.s).toBeCloseTo(1, 12);
    const c = { x: (350 - v0.x) / v0.s, y: (200 - v0.y) / v0.s };
    expect(toScreen(v, c).x).toBeCloseTo(350, 9);
    expect(toScreen(v, c).y).toBeCloseTo(200, 9);
  });

  it('pinchView: Verschieben beider Finger verschiebt mit, Maßstab begrenzt', () => {
    const v0 = { s: 1.5, x: 0, y: 0 };
    const v = pinchView(v0, { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 30, y: 40 }, { x: 330, y: 40 }, 0.3, 2);
    expect(v.s).toBe(2);
    // Inhalt unter der Anfangsmitte (50, 0) liegt jetzt unter der neuen Mitte (180, 40)
    const c = { x: 50 / 1.5, y: 0 };
    expect(toScreen(v, c).x).toBeCloseTo(180, 9);
    expect(toScreen(v, c).y).toBeCloseTo(40, 9);
  });
});
