import { useEffect, useRef, useState } from 'react';

/** Begrenzen und – bei `integer` – runden ([min]/[max] optional). */
function clampValue(v: number, min?: number, max?: number, integer = false): number {
  let r = v;
  if (min !== undefined) r = Math.max(min, r);
  if (max !== undefined) r = Math.min(max, r);
  return integer ? Math.round(r) : r;
}

/** Nachkommastellen einer Schrittweite (0,05 → 2) – verhindert 0,30000000000000004. */
function stepDecimals(step: number): number {
  const text = String(step);
  const dot = text.indexOf('.');
  return dot < 0 ? 0 : Math.min(6, text.length - dot - 1);
}

/**
 * Zahleneingabe, bei der sich das letzte Zeichen löschen lässt.
 *
 * Vorher wurde der Zahlenwert direkt an das Feld gebunden und bei `isNaN`
 * verworfen: Beim Leeren des Feldes sprang es sofort auf den alten Wert zurück,
 * man konnte also nicht bis auf „leer“ löschen. Hier hält das Feld den Text
 * lokal, übernimmt nur gültige Zahlen ins Modell und stellt beim Verlassen
 * (Blur/Enter) den letzten gültigen Wert wieder her bzw. begrenzt auf min/max.
 *
 * Zusätzlich lässt sich der Wert mit dem **Mausrad** schrittweise ändern
 * (Schrittweite = `step`, begrenzt auf min/max).
 */
export function NumberInput({
  value, onChange, min, max, step, integer = false, className, title, disabled,
}: {
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  /** Nur ganze Zahlen (z. B. Zeitpunkte in Sekunden). */
  integer?: boolean;
  className?: string;
  title?: string;
  disabled?: boolean;
}) {
  const [text, setText] = useState(() => String(value));
  const [syncedValue, setSyncedValue] = useState(value);
  const [editing, setEditing] = useState(false);
  // Holds the onChange from when the user focused — so blur always commits to the
  // node that was being edited, not the node selected after a click.
  const onChangeAtFocus = useRef(onChange);
  const inputRef = useRef<HTMLInputElement>(null);

  // Von außen gesetzte Werte übernehmen, solange nicht getippt wird
  // (Muster „State beim Props-Wechsel anpassen“ – ohne Effekt).
  if (!editing && value !== syncedValue) {
    setSyncedValue(value);
    setText(String(value));
  }

  const clamp = (v: number) => clampValue(v, min, max, integer);

  // Zuletzt per Mausrad gesetzter Wert. Mehrere Rad-Events können in denselben
  // Render fallen (React fasst Updates zusammen); dann ist `text` noch alt und
  // es ginge ein Schritt verloren.
  const lastWheelValue = useRef<number | null>(null);

  /**
   * Mausrad: Wert verkleinern/vergrößern, solange der Zeiger über dem Feld steht.
   *
   * React registriert `onWheel` passiv am Root-Container – `preventDefault()`
   * wäre dort wirkungslos („Unable to preventDefault inside passive event
   * listener“), und das Panel würde zusätzlich scrollen. Deshalb ein nativer
   * Listener mit `{ passive: false }`, der bei Bedarfsänderung neu registriert
   * wird (so sieht er immer den aktuellen Stand).
   *
   * Verwendet bewusst den **aktuellen** `onChange` (nicht `onChangeAtFocus`):
   * das Rad wirkt ohne Fokus und darf deshalb nicht in den zuletzt fokussierten
   * Knoten schreiben.
   */
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (disabled || e.deltaY === 0) return;
      const parsed = parseFloat(text);
      const base = lastWheelValue.current ?? (Number.isFinite(parsed) ? parsed : value);
      const stepSize = step && step > 0 ? step : 1;
      const factor = 10 ** stepDecimals(stepSize);
      const raw = base - Math.sign(e.deltaY) * stepSize; // Rad nach unten = kleiner
      const next = clampValue(Math.round(raw * factor) / factor, min, max, integer);
      // An der Grenze nicht die Seite blockieren, sondern normal scrollen lassen
      if (next === base) return;
      e.preventDefault();
      lastWheelValue.current = next;
      setText(String(next));
      onChange(next);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [text, value, onChange, min, max, step, integer, disabled]);

  // Von außen gesetzter Wert verwirft den Rad-Zwischenstand
  useEffect(() => { lastWheelValue.current = null; }, [value, text]);

  const commit = () => {
    setEditing(false);
    const parsed = parseFloat(text);
    if (text.trim() === '' || !Number.isFinite(parsed)) {
      setText(String(syncedValue));
      return;
    }
    const clamped = clamp(parsed);
    setText(String(clamped));
    if (clamped !== syncedValue) onChangeAtFocus.current(clamped);
  };

  return (
    <input
      ref={inputRef}
      type="number"
      inputMode="decimal"
      value={text}
      min={min} max={max} step={step}
      disabled={disabled}
      title={title}
      onFocus={() => { setEditing(true); onChangeAtFocus.current = onChange; }}
      onChange={e => {
        const raw = e.target.value;
        setText(raw);
        const v = parseFloat(raw);
        // Zwischenzustände (leer, „-“, „1e“) zulassen, nur gültige Zahlen übernehmen
        if (raw.trim() !== '' && Number.isFinite(v)) onChange(integer ? Math.round(v) : v);
      }}
      onBlur={commit}
      onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
      className={className}
    />
  );
}
