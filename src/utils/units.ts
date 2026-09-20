/**
 * Druckeinheiten.
 *
 * Gerechnet wird im gesamten Modell in **Pascal** (SI-Einheiten, so bleiben die
 * Rohrnetz- und Pumpengleichungen unverändert). Angezeigt wird dem Nutzer
 * durchgängig in **mBar** – 1 mBar = 100 Pa, also z. B. 5000 Pa → 50,0 mBar.
 */
export const PA_PER_MBAR = 100;

/** Pascal → mBar (Anzeige). */
export const paToMbar = (pa: number): number => pa / PA_PER_MBAR;

/** mBar → Pascal (Eingabe), ganzzahlig wie das Modell. */
export const mbarToPa = (mbar: number): number => Math.round(mbar * PA_PER_MBAR);

/** Einheitenkürzel für Eingabefelder. */
export const MBAR = 'mBar';

/**
 * Druck als Text in mBar. Bis 100 mBar eine Nachkommastelle (kleine
 * Druckverluste bleiben sichtbar), darüber ganzzahlig.
 */
export function formatPressure(pa: number, digits?: number): string {
  const mbar = paToMbar(pa);
  const d = digits ?? (Math.abs(mbar) >= 100 ? 0 : 1);
  return `${mbar.toFixed(d)} mBar`;
}
