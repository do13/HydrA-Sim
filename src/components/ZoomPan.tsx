/**
 * Bildschirm-Zoom für eine statische Grafik (Hydraulikschema in der
 * Druckvorschau): Zwei-Finger-Geste, Strg+Mausrad bzw. Touchpad-Pinch,
 * Ziehen bei Vergrößerung, Schaltflächen +/−/Einpassen, Doppelklick setzt
 * zurück. Gedruckt wird immer in Originalgröße (`index.css`, `.zoom-content`).
 *
 * In Originalgröße scrollt ein Finger wie gewohnt die Seite weiter; die
 * Fläche selbst verbietet die Browser-Gesten (`touch-action: none`), damit
 * die Zwei-Finger-Geste hier ankommt und nicht die ganze Seite zoomt.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode, type PointerEvent as RPointerEvent } from 'react';
import { clampOffset, clampScale, pinchView, zoomAt, type View } from './zoomPanMath';

interface Pt { x: number; y: number }

const MAX_SCALE = 6;
const STEP = 1.5;
const IDENTITY: View = { s: 1, x: 0, y: 0 };

/** Punkt in Koordinaten des Rahmens. */
function localPoint(el: HTMLElement, e: { clientX: number; clientY: number }): Pt {
  const r = el.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}

export function ZoomPan({ children }: { children: ReactNode }) {
  const frame = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>(IDENTITY);
  const viewRef = useRef<View>(IDENTITY);
  /** Aktive Finger/Zeiger in Bildschirmkoordinaten (der Rahmen wandert beim Scrollen mit). */
  const pointers = useRef(new Map<number, Pt>());
  /** Ausgangslage der laufenden Geste (neu bei jedem Finger mehr oder weniger). */
  const gesture = useRef<{ view: View; pts: Pt[] } | null>(null);

  /** Ansicht setzen; `s` muss schon begrenzt sein, die Verschiebung wird hier begrenzt. */
  const commit = useCallback((v: View) => {
    const r = frame.current?.getBoundingClientRect();
    const next = clampOffset(v, r?.width ?? 0, r?.height ?? 0);
    viewRef.current = next;
    setView(next);
  }, []);
  /** Zoom auf Maßstab `s` um den Rahmenpunkt `p`. */
  const zoomTo = useCallback((p: Pt, s: number) => {
    commit(zoomAt(viewRef.current, p, clampScale(s, MAX_SCALE)));
  }, [commit]);

  /** Aktive Zeiger in Rahmenkoordinaten. */
  const localPoints = () => {
    const r = frame.current!.getBoundingClientRect();
    return [...pointers.current.values()].map(c => ({ x: c.x - r.left, y: c.y - r.top }));
  };
  const restart = () => {
    gesture.current = pointers.current.size ? { view: viewRef.current, pts: localPoints() } : null;
  };

  const onPointerDown = (e: RPointerEvent) => {
    if (!frame.current || (e.target as HTMLElement).closest('button')) return;
    if (e.pointerType === 'mouse' && (e.button !== 0 || viewRef.current.s <= 1)) return;
    frame.current.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    restart();
  };

  const onPointerMove = (e: RPointerEvent) => {
    const g = gesture.current;
    const prev = pointers.current.get(e.pointerId);
    if (!frame.current || !g || !prev) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const pts = localPoints();
    if (pts.length >= 2 && g.pts.length >= 2) {
      commit(pinchView(g.view, g.pts[0], g.pts[1], pts[0], pts[1], 1, MAX_SCALE));
    } else if (pts.length === 1) {
      if (g.view.s > 1) {
        commit({ ...g.view, x: g.view.x + pts[0].x - g.pts[0].x, y: g.view.y + pts[0].y - g.pts[0].y });
      } else if (e.pointerType !== 'mouse') {
        // Originalgröße: ein Finger scrollt die Druckvorschau.
        frame.current.closest('.print-root')?.scrollBy(prev.x - e.clientX, prev.y - e.clientY);
      }
    }
  };

  const onPointerEnd = (e: RPointerEvent) => {
    if (!pointers.current.delete(e.pointerId)) return;
    restart();
  };

  // Strg+Mausrad und Touchpad-Pinch (kommt als Rad mit ctrlKey) zoomen um den
  // Mauszeiger; ohne Strg scrollt das Rad die Seite wie gewohnt.
  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      zoomTo(localPoint(el, e), viewRef.current.s * Math.exp(-e.deltaY * 0.01));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomTo]);

  const zoomCenter = (factor: number) => {
    const r = frame.current?.getBoundingClientRect();
    zoomTo({ x: (r?.width ?? 0) / 2, y: (r?.height ?? 0) / 2 }, view.s * factor);
  };
  const reset = () => commit(IDENTITY);
  const zoomed = view.s > 1.001;
  const btn = 'h-7 min-w-7 rounded border border-gray-300 bg-white/90 px-1.5 text-[14px] leading-none text-gray-700 shadow-sm hover:bg-gray-50 disabled:opacity-40';

  return (
    <div ref={frame} className="relative overflow-hidden print:overflow-visible"
      style={{ touchAction: 'none', cursor: zoomed ? 'grab' : undefined }}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd} onPointerCancel={onPointerEnd}
      onDoubleClick={e => { if (!(e.target as HTMLElement).closest('button')) reset(); }}>
      <div className="zoom-content origin-top-left"
        style={{ transform: zoomed ? `translate(${view.x}px, ${view.y}px) scale(${view.s})` : undefined }}>
        {children}
      </div>
      <div className="no-print absolute right-1 top-1 flex gap-1">
        <button type="button" className={btn} title="Vergrößern (auch Zwei-Finger-Geste oder Strg+Mausrad)" aria-label="Vergrößern"
          disabled={view.s >= MAX_SCALE - 1e-6} onClick={() => zoomCenter(STEP)}>+</button>
        <button type="button" className={btn} title="Verkleinern" aria-label="Verkleinern"
          disabled={!zoomed} onClick={() => zoomCenter(1 / STEP)}>−</button>
        <button type="button" className={`${btn} text-[10px]`} title="Ganzes Schema zeigen (auch Doppelklick)"
          disabled={!zoomed} onClick={reset}>Einpassen</button>
      </div>
    </div>
  );
}
