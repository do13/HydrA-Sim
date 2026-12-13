/**
 * Zwei-Finger-Zoom auf der Zeichenfläche – auch wenn ein Finger auf einem
 * Bauteil oder einer Leitung liegt. React Flow zoomt per Geste nur, wenn die
 * Berührungen auf der freien Fläche beginnen; auf einem Knoten übernimmt das
 * Ziehen des Knotens die Berührung und der Zoom bekommt sie nie zu sehen.
 *
 * Die Hülle der Zeichenfläche hört deshalb in der Capture-Phase mit: Sobald
 * zwei Finger liegen, rechnet sie die Ansicht selbst (`setViewport`) und hält
 * Start und Bewegung von React Flow fern, bis alle Finger oben sind – so
 * verschiebt sich weder ein Bauteil noch springt die Ansicht beim Loslassen.
 * Ende-Ereignisse laufen durch, damit begonnene Gesten sauber enden.
 */
import { useEffect, type RefObject } from 'react';
import { useReactFlow } from '@xyflow/react';
import { pinchView, type View } from './zoomPanMath';

interface Pt { x: number; y: number }

function touchById(list: TouchList, id: number): Touch | null {
  for (let i = 0; i < list.length; i++) if (list[i].identifier === id) return list[i];
  return null;
}

export function useCanvasPinch(wrapper: RefObject<HTMLElement | null>, minZoom: number, maxZoom: number) {
  const { getViewport, setViewport } = useReactFlow();

  useEffect(() => {
    const el = wrapper.current;
    if (!el) return;
    let pinch: { view: View; ids: [number, number]; a0: Pt; b0: Pt } | null = null;
    /** Seit Beginn einer Zwei-Finger-Geste, bis alle Finger oben sind. */
    let active = false;

    const local = (t: Touch): Pt => {
      const r = (el.querySelector('.react-flow') ?? el).getBoundingClientRect();
      return { x: t.clientX - r.left, y: t.clientY - r.top };
    };
    const begin = (touches: TouchList) => {
      const [a, b] = [touches[0], touches[1]];
      const vp = getViewport();
      pinch = { view: { s: vp.zoom, x: vp.x, y: vp.y }, ids: [a.identifier, b.identifier], a0: local(a), b0: local(b) };
    };

    const onStart = (e: TouchEvent) => {
      if (e.touches.length < 2) return;
      active = true;
      begin(e.touches);
      e.preventDefault();
      e.stopPropagation();
    };
    const onMove = (e: TouchEvent) => {
      if (!active) return;
      e.preventDefault();
      e.stopPropagation();
      if (!pinch) return;
      const a = touchById(e.touches, pinch.ids[0]), b = touchById(e.touches, pinch.ids[1]);
      if (!a || !b) return;
      const v = pinchView(pinch.view, pinch.a0, pinch.b0, local(a), local(b), minZoom, maxZoom);
      setViewport({ x: v.x, y: v.y, zoom: v.s });
    };
    const onEnd = (e: TouchEvent) => {
      if (!active) return;
      if (e.touches.length >= 2) begin(e.touches);  // weiter mit den verbliebenen Fingern
      else pinch = null;
      if (e.touches.length === 0) active = false;
    };

    const opts = { capture: true, passive: false } as const;
    el.addEventListener('touchstart', onStart, opts);
    el.addEventListener('touchmove', onMove, opts);
    el.addEventListener('touchend', onEnd, true);
    el.addEventListener('touchcancel', onEnd, true);
    return () => {
      el.removeEventListener('touchstart', onStart, opts);
      el.removeEventListener('touchmove', onMove, opts);
      el.removeEventListener('touchend', onEnd, true);
      el.removeEventListener('touchcancel', onEnd, true);
    };
  }, [wrapper, getViewport, setViewport, minZoom, maxZoom]);
}
