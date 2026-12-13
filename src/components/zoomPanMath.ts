/** Ansicht einer gezoomten Grafik: Maßstab und Verschiebung in Pixeln (Bildschirm = Inhalt · s + (x, y)). */
export interface View { s: number; x: number; y: number }

export const clampScale = (s: number, maxScale: number) => Math.min(maxScale, Math.max(1, s));

/**
 * Begrenzt die Verschiebung so, dass der Inhalt den Rahmen (w × h, in
 * Originalgröße gleich groß wie der Inhalt) immer ganz füllt. Den Maßstab
 * vorher mit `clampScale` begrenzen, sonst wandert der Fixpunkt.
 */
export function clampOffset(v: View, w: number, h: number): View {
  const clamp = (t: number, len: number) => Math.min(0, Math.max(len * (1 - v.s), t));
  return { s: v.s, x: clamp(v.x, w), y: clamp(v.y, h) };
}

/** Neuer Maßstab `s` mit festem Punkt `p` (Rahmenkoordinaten): der Inhalt unter `p` bleibt dort. */
export function zoomAt(v: View, p: { x: number; y: number }, s: number): View {
  const k = s / v.s;
  return { s, x: p.x - (p.x - v.x) * k, y: p.y - (p.y - v.y) * k };
}

interface Pt { x: number; y: number }

/**
 * Zwei-Finger-Geste: Ausgangsansicht `v0` mit den Fingern bei `a0`/`b0`, jetzt
 * bei `a`/`b`. Der Abstand der Finger ändert den Maßstab (begrenzt auf
 * minScale … maxScale); der Inhalt, der anfangs unter ihrer Mitte lag, folgt
 * der aktuellen Mitte – so lässt sich beim Zoomen auch verschieben.
 */
export function pinchView(v0: View, a0: Pt, b0: Pt, a: Pt, b: Pt, minScale: number, maxScale: number): View {
  const d0 = Math.hypot(a0.x - b0.x, a0.y - b0.y);
  const d = Math.hypot(a.x - b.x, a.y - b.y);
  const s = Math.min(maxScale, Math.max(minScale, v0.s * (d0 > 0 ? d / d0 : 1)));
  const m0 = { x: (a0.x + b0.x) / 2, y: (a0.y + b0.y) / 2 };
  const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const cx = (m0.x - v0.x) / v0.s, cy = (m0.y - v0.y) / v0.s;
  return { s, x: m.x - cx * s, y: m.y - cy * s };
}
