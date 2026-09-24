import { useRef, useState } from 'react';

/**
 * Zahleneingabe, bei der sich das letzte Zeichen löschen lässt.
 *
 * Vorher wurde der Zahlenwert direkt an das Feld gebunden und bei `isNaN`
 * verworfen: Beim Leeren des Feldes sprang es sofort auf den alten Wert zurück,
 * man konnte also nicht bis auf „leer“ löschen. Hier hält das Feld den Text
 * lokal, übernimmt nur gültige Zahlen ins Modell und stellt beim Verlassen
 * (Blur/Enter) den letzten gültigen Wert wieder her bzw. begrenzt auf min/max.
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

  // Von außen gesetzte Werte übernehmen, solange nicht getippt wird
  // (Muster „State beim Props-Wechsel anpassen“ – ohne Effekt).
  if (!editing && value !== syncedValue) {
    setSyncedValue(value);
    setText(String(value));
  }

  const clamp = (v: number) => {
    let r = v;
    if (min !== undefined) r = Math.max(min, r);
    if (max !== undefined) r = Math.min(max, r);
    return integer ? Math.round(r) : r;
  };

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
