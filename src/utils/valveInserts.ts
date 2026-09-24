/**
 * Ventileinsatz-Datenbank (Thermostatventile).
 *
 * Ein Thermostatventil besteht aus dem **Ventileinsatz** (Typ + Voreinstellung)
 * und dem **Thermostatkopf**, der den Hub über die Regelabweichung
 * ΔT = T_Soll − T_Raum steuert. Der wirksame kV-Wert ergibt sich damit erst aus
 * dem Zusammenspiel von Voreinstellung *und* Öffnung — nicht aus einem
 * einzelnen, konstanten kV-Wert.
 *
 * Die Datenbank enthält je Typ die gemessenen kV-Werte [m³/h] als Matrix
 * „Regelabweichung × Voreinstellung". Zwischen den Stützstellen wird linear
 * interpoliert (auch für andere Regelabweichungen als die tabellierten).
 *
 * Hinweise zur Ableitung unbekannter Werte siehe `valveFullOpenKvs()`.
 */

/** Eine kV-Messreihe eines Ventileinsatzes bei fester Regelabweichung. */
export interface ValveInsertCurve {
  /** Regelabweichung (T_Soll − T_Raum) [K], bei der die kV-Werte gelten. */
  deviationK: number;
  /** kV-Werte [m³/h]; Index 0 = Voreinstellung 1. */
  kvs: number[];
}

export interface ValveInsert {
  id: string;
  name: string;
  description?: string;
  /** Anzahl der Voreinstellstufen (1..presetCount). */
  presetCount: number;
  /** Gemessene kV-Reihen (siehe {@link ValveInsertCurve}). */
  curves: ValveInsertCurve[];
  /** Ab dieser Regelabweichung gilt das Ventil als vollständig geöffnet [K]. */
  fullOpenDeviationK: number;
  /**
   * kV-Wert je Voreinstellung bei vollständig geöffnetem Ventil [m³/h].
   * `null` = Wert nicht bekannt; er wird dann über das Reihenwiderstandsmodell
   * aus dem bekannten Wert derselben Reihe abgeleitet (siehe `valveFullOpenKvs`).
   */
  fullOpenKvs: (number | null)[];
}

// ── Datenbank ─────────────────────────────────────────────────────────────────

/**
 * AV9 (9 Voreinstellstufen).
 *
 * - 2 K Regelabweichung: 0,05 / 0,09 / 0,14 / 0,20 / 0,26 / 0,32 / 0,43 / 0,57 / 0,67
 * - 1 K Regelabweichung: 0,05 / 0,09 / 0,13 / 0,17 / 0,21 / 0,25 / 0,29 / 0,33 / 0,36
 * - vollständig geöffnet (≈ 4 K), Voreinstellung 9: 1,2 m³/h
 *   (Werte kleinerer Voreinstellungen unbekannt → über das
 *   Reihenwiderstandsmodell abgeleitet, siehe `valveFullOpenKvs`)
 */
const AV9: ValveInsert = {
  id: 'AV9',
  name: 'AV9',
  description: '9 Voreinstellstufen, voll offen (Voreinstellung 9) 1,2 m³/h',
  presetCount: 9,
  curves: [
    { deviationK: 1, kvs: [0.05, 0.09, 0.13, 0.17, 0.21, 0.25, 0.29, 0.33, 0.36] },
    { deviationK: 2, kvs: [0.05, 0.09, 0.14, 0.20, 0.26, 0.32, 0.43, 0.57, 0.67] },
  ],
  fullOpenDeviationK: 4,
  fullOpenKvs: [null, null, null, null, null, null, null, null, 1.2],
};

/** Alle bekannten Ventileinsätze. */
export const VALVE_INSERTS: ValveInsert[] = [AV9];

/** Standard-Ventileinsatz für neue Auslegungen. */
export const DEFAULT_VALVE_INSERT_ID = AV9.id;

/** Standard-Regeldifferenz für die Auslegung der Voreinstellung [K]. */
export const DEFAULT_DESIGN_DEVIATION_K = 2;

/** Wenn ohne Ventileinsatz gerechnet wird (Altdaten): Proportionalbereich-Ersatz [K]. */
export const LEGACY_PROPORTIONAL_BAND_K = 2;

export function getValveInsert(id: string | undefined): ValveInsert | undefined {
  if (!id) return undefined;
  return VALVE_INSERTS.find(v => v.id === id);
}

// ── Ableitung / Interpolation ─────────────────────────────────────────────────

/** kV-Reihe, die als Bezug für die Ableitung dient (größte tabellierte Abweichung). */
function referenceCurve(insert: ValveInsert): ValveInsertCurve {
  return [...insert.curves].sort((a, b) => b.deviationK - a.deviationK)[0];
}

/**
 * Hydraulischer Widerstand eines Ventils mit dem kV-Wert [m³/h].
 *
 * Voreinstellung und Thermostatspalt liegen in Reihe, deshalb addieren sich die
 * Widerstände `1/kV²` (nicht die kV-Werte selbst).
 */
function valveResistance(kVm3h: number): number {
  return 1 / (kVm3h * kVm3h);
}

const fullOpenCache = new Map<string, number[]>();

/**
 * kV-Werte aller Voreinstellungen bei vollständig geöffnetem Ventil.
 *
 * Bekannte Werte (`fullOpenKvs`) werden direkt übernommen. Unbekannte Werte
 * werden über das **Reihenwiderstandsmodell** abgeleitet: der Widerstand des
 * Thermostatteils ist eine Eigenschaft des Ventiloberteils und damit
 * unabhängig von der Voreinstellung. Aus einem einzigen bekannten
 * voll-offen-Wert (Anker) folgt daher für jede Voreinstellung:
 *
 *     1/kV_offen(p)² = 1/kV_Bezug(p)² + ΔR
 *     ΔR = 1/kV_offen(Anker)² − 1/kV_Bezug(Anker)²
 *
 * Weil der Widerstand der Voreinstellbohrung bei kleinen Voreinstellungen
 * dominiert, wachsen die voll-offen-Werte dort kaum noch über die
 * Bezugsreihe hinaus; zu großen Voreinstellungen hin legen sie deutlich zu.
 * Genau dieses Zusammenlaufen der Kurven zeigt sich in den
 * Herstellerdiagrammen (z. B. „1 K" / „2 K" / „max." über der Voreinstellstufe).
 *
 * Gegenprobe mit den AV9-Daten: überträgt man dasselbe Modell mit demselben
 * Ansatz von der 2-K- auf die 1-K-Reihe (ΔR = R_1K − R_2K an der
 * Voreinstellung 9), ergibt sich die tabellierte 1-K-Reihe bis auf wenige
 * Prozent (siehe `valveInserts.test.ts`).
 *
 * Ist kein voll-offen-Wert bekannt, dient die Bezugsreihe selbst als Obergrenze.
 */
export function valveFullOpenKvs(insert: ValveInsert, preset: number): number {
  const table = fullOpenTable(insert);
  const idx = clampPresetIndex(insert, preset);
  return table[idx];
}

function fullOpenTable(insert: ValveInsert): number[] {
  const cached = fullOpenCache.get(insert.id);
  if (cached) return cached;

  const ref = referenceCurve(insert);
  const table = [...ref.kvs];

  // Anker: eine Voreinstellung, deren voll-offen-Wert bekannt ist
  const knownIndex = insert.fullOpenKvs.findIndex(v => v != null);
  if (knownIndex >= 0 && ref.kvs[knownIndex] > 0) {
    const anchorFull = insert.fullOpenKvs[knownIndex] as number;
    const deltaR = valveResistance(anchorFull) - valveResistance(ref.kvs[knownIndex]);
    for (let i = 0; i < ref.kvs.length; i++) {
      const known = insert.fullOpenKvs[i];
      table[i] = known != null
        ? known
        : 1 / Math.sqrt(valveResistance(ref.kvs[i]) + deltaR);
    }
  }

  fullOpenCache.set(insert.id, table);
  return table;
}

/** Alle Voreinstellstufen eines Einsatzes, aufsteigend (z. B. [1..9]). */
export function valvePresets(insert: ValveInsert): number[] {
  return Array.from({ length: insert.presetCount }, (_, i) => i + 1);
}

function clampPresetIndex(insert: ValveInsert, preset: number): number {
  const p = Math.round(Number.isFinite(preset) ? preset : insert.presetCount);
  return Math.min(insert.presetCount, Math.max(1, p)) - 1;
}

/**
 * Wirksamer kV-Wert [m³/h] des Ventileinsatzes bei gegebener Regelabweichung.
 *
 * Stützstellen: 0 K → 0 (Ventil geschlossen), die tabellierten kV-Reihen und
 * „vollständig geöffnet" bei `fullOpenDeviationK`. Dazwischen linear, oberhalb
 * `fullOpenDeviationK` konstant auf dem voll-offen-Wert. Negative
 * Regelabweichungen (Raum wärmer als Sollwert) ergeben 0.
 */
export function valveKvsAt(insert: ValveInsert, preset: number, deviationK: number): number {
  const idx = clampPresetIndex(insert, preset);
  const fullOpen = fullOpenTable(insert)[idx];
  if (!(deviationK > 0)) return 0;
  if (deviationK >= insert.fullOpenDeviationK) return fullOpen;

  const points = [
    { d: 0, kv: 0 },
    ...[...insert.curves]
      .sort((a, b) => a.deviationK - b.deviationK)
      .filter(c => c.deviationK > 0 && c.deviationK < insert.fullOpenDeviationK)
      .map(c => ({ d: c.deviationK, kv: c.kvs[idx] })),
    { d: insert.fullOpenDeviationK, kv: fullOpen },
  ];

  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (deviationK <= b.d) {
      const t = (deviationK - a.d) / (b.d - a.d);
      return a.kv + t * (b.kv - a.kv);
    }
  }
  return fullOpen;
}

/**
 * Relative Öffnung des Ventils bezogen auf den voll-offen-kV-Wert der
 * eingestellten Voreinstellung (0..1). Dient der Anzeige (Öffnungsgrad) und
 * ersetzt den früheren Hub aus dem Proportionalbereich.
 */
export function valveRelativeOpening(insert: ValveInsert, preset: number, deviationK: number): number {
  const fullOpen = valveFullOpenKvs(insert, preset);
  if (!(fullOpen > 0)) return 0;
  return Math.min(1, Math.max(0, valveKvsAt(insert, preset, deviationK) / fullOpen));
}

/**
 * Kleinste Voreinstellung, deren kV-Wert bei `deviationK` den geforderten Wert
 * erreicht. Reicht keine Stufe aus, wird die größte Voreinstellung geliefert
 * (die Voreinstellung wird damit niemals unterdimensioniert gewählt).
 */
export function designValvePreset(insert: ValveInsert, requiredKv: number, deviationK: number): number {
  if (!(requiredKv > 0)) return 1;
  for (const p of valvePresets(insert)) {
    if (valveKvsAt(insert, p, deviationK) >= requiredKv) return p;
  }
  return insert.presetCount;
}

/** kV-Bereich [min, max] eines Einsatzes bei gegebener Regelabweichung (Voreinstellung 1..n). */
export function valveKvsRange(insert: ValveInsert, deviationK: number): { min: number; max: number } {
  const presets = valvePresets(insert);
  return {
    min: valveKvsAt(insert, presets[0], deviationK),
    max: valveKvsAt(insert, presets[presets.length - 1], deviationK),
  };
}
