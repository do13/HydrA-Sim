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
  /**
   * Stufenlos einstellbar (z. B. Verteiler mit Durchflussmesser): Die
   * Voreinstellung darf jeden Wert zwischen 1 und `presetCount` annehmen, die
   * kV-Werte werden zwischen den Stützstellen linear interpoliert. Eingestellt
   * wird in der Praxis der Durchfluss, nicht die Stellung.
   */
  stepless?: boolean;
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
  /**
   * kV-Wert des Elements **vor** dem Differenzdruckregler [m³/h].
   *
   * Damit wird der **volumenstromabhängige Druckverlust des Reglers selbst**
   * beschrieben (über den Ausgangsdruck hinaus): Der Regler braucht auf der
   * Vorderseite umso mehr Druck, je mehr Wasser er durchlassen soll –
   * $\Delta p_{vor}(\dot V) = (\dot V / k_{V,vor})^2 \cdot 1\,\text{bar}$.
   *
   * Folge: Das Ventil braucht bei großen Volumenströmen einen höheren
   * **Vordruck**, um überhaupt regeln zu können (siehe
   * {@link valveRequiredUpstreamPressurePa}). Ist er nicht vorhanden, wirkt die
   * Anordnung wie die Reihenschaltung von Einsatz und diesem Element.
   *
   * Der Wert ist rechnerisch eine Reihenschaltung (Widerstände addieren sich,
   * $1/k^2$), hydraulisch bedeutet er aber eine Druckanforderung, keine
   * zusätzliche Drossel – die Durchflussgrenze des Ventils hängt allein am
   * Ventileinsatz (`regulatedDpPa`).
   */
  upstreamKvs?: number[];
  /**
   * Differenzdruckregler („dynamisches" Ventil): hält über dem Ventileinsatz
   * diesen Differenzdruck [Pa] konstant – z. B. 10 000 Pa = 100 mbar.
   *
   * Wirkung: Der Volumenstrom ist nach oben begrenzt auf
   * $k_V(\text{Voreinstellung}, \Delta T) \cdot \sqrt{\Delta p_{reg} / 1\,\text{bar}}$
   * (nur der **Einsatz** sieht den Regeldruck, nicht das vorgeschaltete
   * Element) und damit unabhängig vom Druck, der im Netz zur Verfügung steht.
   * Reicht der Vordruck nicht aus, kann der Regler seinen Sollwert nicht halten
   * und die Anordnung verhält sich wie eine Reihenschaltung (siehe `upstreamKvs`).
   */
  regulatedDpPa?: number;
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
  id: 'OventropAV9',
  name: 'Oventrop AV9',
  description: '9 Voreinstellstufen, voll offen (Voreinstellung 9) 1,2 m³/h',
  presetCount: 9,
  curves: [
    { deviationK: 1, kvs: [0.05, 0.09, 0.13, 0.17, 0.21, 0.25, 0.29, 0.33, 0.36] },
    { deviationK: 2, kvs: [0.05, 0.09, 0.14, 0.20, 0.26, 0.32, 0.43, 0.57, 0.67] },
  ],
  fullOpenDeviationK: 4,
  fullOpenKvs: [null, null, null, null, null, null, null, null, 1.2],
};

/**
 * Oventrop A – **keine** Voreinstellung (eine einzige Stufe).
 *
 * - 1 K: 0,50 · 1,5 K: 0,73 · 2 K: 0,95 · vollständig geöffnet (4 K): 1,35 m³/h
 */
const OVENTROP_A: ValveInsert = {
  id: 'OventropA',
  name: 'Oventrop A',
  description: 'ohne Voreinstellung, voll offen (4 K) 1,35 m³/h',
  presetCount: 1,
  curves: [
    { deviationK: 1, kvs: [0.50] },
    { deviationK: 1.5, kvs: [0.73] },
    { deviationK: 2, kvs: [0.95] },
  ],
  fullOpenDeviationK: 4,
  fullOpenKvs: [1.35],
};

/**
 * Danfoss RA-N (8 Voreinstellstufen).
 *
 * - 1 K: 0,04 / 0,09 / 0,15 / 0,22 / 0,28 / 0,33 / 0,36 / 0,43
 * - 2 K: 0,04 / 0,09 / 0,16 / 0,25 / 0,36 / 0,43 / 0,52 / 0,73
 * - vollständig geöffnet (4 K), Voreinstellung 8: 0,90 m³/h
 *   (Werte kleinerer Voreinstellungen über das Reihenwiderstandsmodell)
 */
const RA_N_CURVES: ValveInsertCurve[] = [
  { deviationK: 1, kvs: [0.04, 0.09, 0.15, 0.22, 0.28, 0.33, 0.36, 0.43] },
  { deviationK: 2, kvs: [0.04, 0.09, 0.16, 0.25, 0.36, 0.43, 0.52, 0.73] },
];
const RA_N_FULL_OPEN: (number | null)[] = [null, null, null, null, null, null, null, 0.9];

const DANFOSS_RA_N: ValveInsert = {
  id: 'DanfossRAN',
  name: 'Danfoss RA-N',
  description: '8 Voreinstellstufen 1-7, N, voll offen (Voreinstellung 8) 0,90 m³/h',
  presetCount: 8,
  curves: RA_N_CURVES,
  fullOpenDeviationK: 4,
  fullOpenKvs: RA_N_FULL_OPEN,
};

/**
 * Danfoss RA-DV („Dynamic Valve") – voreinstellbares Ventil mit eingebautem
 * Differenzdruckregler.
 *
 * Quelle: Danfoss Datenblatt „Dynamic Valve™ RA-DV" (AI125086402935de,
 * Ausgabe 01/2026), Technische Daten: Min./max. Differenzdruck 0,1 / 0,6 bar;
 * max. Durchfluss je Voreinstellung 1 … 7, N bei 0,1 bar:
 *
 *     voller Hub (TWA)     10  15  20  35  50  80  100  135 l/h
 *     React, Xp 1 K        10  14  19  31  40  50   57   65 l/h
 *     React, Xp 2 K        10  15  20  35  49  74   85  110 l/h
 *
 * Modell: Der Regler hält **50 mbar** über dem Ventileinsatz; davor liegt sein
 * eigener, volumenstromabhängiger Druckverlust als Element mit **kV 0,6**.
 * Zusammen braucht das Ventil bei Voreinstellung N und 135 l/h genau die
 * 0,1 bar Mindestdifferenzdruck aus dem Datenblatt
 * (0,05 bar + (0,135/0,6)² bar ≈ 0,1 bar).
 *
 * Die kV-Werte des Einsatzes folgen exakt aus den Datenblatt-Durchflüssen
 * bei 50 mbar: kV = V̇ / √0,05 bar. Damit gibt der Regler je Voreinstellung
 * genau den Datenblattwert frei. Kurven: React-Fühler Xp 1 K / 2 K;
 * voll offen (4 K): voller Hub (TWA).
 */
const RA_DV_REGULATED_DP_PA = 5000;
const RA_DV_FLOW_LH = {
  xp1:  [10, 14, 19, 31, 40, 50, 57, 65],
  xp2:  [10, 15, 20, 35, 49, 74, 85, 110],
  full: [10, 15, 20, 35, 50, 80, 100, 135],
};
/** kV des Einsatzes [m³/h], bei dem der Regler (Δp über dem Einsatz) den Durchfluss [l/h] freigibt. */
const kvAtRegulatedDp = (flowLh: number) => flowLh / 1000 / Math.sqrt(RA_DV_REGULATED_DP_PA / 1e5);

const RA_DV_CURVES: ValveInsertCurve[] = [
  { deviationK: 1, kvs: RA_DV_FLOW_LH.xp1.map(kvAtRegulatedDp) },
  { deviationK: 2, kvs: RA_DV_FLOW_LH.xp2.map(kvAtRegulatedDp) },
];
const RA_DV_FULL_OPEN: (number | null)[] = RA_DV_FLOW_LH.full.map(kvAtRegulatedDp);
const DANFOSS_RA_DV: ValveInsert = {
  id: 'DanfossRADV',
  name: 'Danfoss RA-DV',
  description: 'Differenzdruckregler 50 mbar + kV 0,6 vor dem Regler (min. 0,1 bar), 10 – 135 l/h (Danfoss-Datenblatt 01/2026)',
  presetCount: 8,
  curves: RA_DV_CURVES,
  fullOpenDeviationK: 4,
  fullOpenKvs: [...RA_DV_FULL_OPEN],
  upstreamKvs: [0.6],
  regulatedDpPa: RA_DV_REGULATED_DP_PA, // 50 mbar über dem Einsatz
};

/**
 * Heizkreisverteiler – Regulierventil mit Durchflussanzeige (**generisch**).
 *
 * Kein Herstellerdatenblatt: Beispielwerte in der typischen Größenordnung für
 * Fußbodenheizkreise. Im Verteiler sitzt meist ein thermischer Stellantrieb
 * (auf/zu); maßgebend ist dann der Voll-offen-Wert der Voreinstellung. Die
 * Teilhub-Kurven (1 K / 2 K) gelten nur, falls ein Thermostatkopf montiert ist.
 */
const MANIFOLD_FULL_OPEN = [0.10, 0.17, 0.25, 0.35, 0.47, 0.62, 0.80, 1.05];
const MANIFOLD_GENERIC: ValveInsert = {
  id: 'VerteilerGenerisch',
  name: 'Verteilerventil (generisch)',
  description: 'Heizkreisverteiler, 8 Stufen, voll offen 0,10 … 1,05 m³/h (Beispielwerte, kein Datenblatt)',
  presetCount: 8,
  curves: [
    { deviationK: 1, kvs: MANIFOLD_FULL_OPEN.map(k => Math.round(k * 0.5 * 1000) / 1000) },
    { deviationK: 2, kvs: MANIFOLD_FULL_OPEN.map(k => Math.round(k * 0.8 * 1000) / 1000) },
  ],
  fullOpenDeviationK: 4,
  fullOpenKvs: [...MANIFOLD_FULL_OPEN],
};

/**
 * Heizkreisverteiler mit Durchflussmesser im Vorlauf („Flowmeter“), z. B.
 * Weinmann & Schanz Typ ACT2 (Edelstahl, DN 25; Datenblatt 90 840 50):
 *
 * - Durchflussmesser: Kv 1,2, Einstellskala 0 … 5 l/min, stufenlos
 * - Rücklauf: thermostatisches Absperrventil (für Stellantrieb), Kv 3
 * - in Reihe: 1/√(1/1,2² + 1/3²) ≈ 1,11 m³/h – deckt sich mit „Kvs = 1,1“
 *   (Druckverlust bei maximaler Öffnung) im Montageblatt
 * - max. 60 °C, 6 bar
 *
 * Die Stützstellen 1 … 10 dienen nur der stufenlosen Interpolation zwischen
 * fast geschlossen und voll offen. Maßgebend für die Einstellung ist der
 * ausgelegte Durchfluss in l/min, nicht die Stellung.
 */
const MANIFOLD_FLOWMETER_FULL_OPEN = [0.03, 0.06, 0.10, 0.15, 0.22, 0.31, 0.43, 0.60, 0.84, 1.11];
const MANIFOLD_FLOWMETER: ValveInsert = {
  id: 'VerteilerFlowmeter',
  name: 'Verteiler mit Flowmeter (stufenlos)',
  description: 'Heizkreisverteiler mit Durchflussmesser 0 … 5 l/min, stufenlos (z. B. Weinmann & Schanz ACT2): Flowmeter Kv 1,2 + Rücklaufventil Kv 3 → voll offen 1,11 m³/h',
  presetCount: 10,
  stepless: true,
  curves: [
    { deviationK: 1, kvs: MANIFOLD_FLOWMETER_FULL_OPEN.map(k => Math.round(k * 0.5 * 1000) / 1000) },
    { deviationK: 2, kvs: MANIFOLD_FLOWMETER_FULL_OPEN.map(k => Math.round(k * 0.8 * 1000) / 1000) },
  ],
  fullOpenDeviationK: 4,
  fullOpenKvs: [...MANIFOLD_FLOWMETER_FULL_OPEN],
};

/** Standard-Ventil für Fußbodenheizkreise (Heizkreisverteiler). */
export const DEFAULT_FLOOR_VALVE_INSERT_ID = MANIFOLD_GENERIC.id;

/** Alle bekannten Ventileinsätze. */
// ── IMI Heimeier ──────────────────────────────────────────────────────────────
//
// kV-Werte mit Thermostat-Kopf, DN 10/15/20 (bei V-exact II alle DN gleich).
// „voll offen" (4 K) = kvs-Wert des Datenblatts.

/**
 * Heimeier V-exact II (seit 2012): stufenlose Präzisions-Voreinstellung 1 … 8,
 * Werkseinstellung 8.
 *
 * Quelle: IMI Heimeier Datenblatt „V-exact II" (1210-01.483 DE, ed. 8, 10/2023),
 * Tabelle „Ventilunterteil (DN 10/15/20) mit Thermostat-Kopf".
 */
const HEIMEIER_V_EXACT_II: ValveInsert = {
  id: 'HeimeierVexactII',
  name: 'Heimeier V-exact II',
  description: 'seit 2012, Voreinstellung 1 … 8 (stufenlos), voll offen (8) 0,86 m³/h – Datenblatt 10/2023',
  presetCount: 8,
  curves: [
    { deviationK: 1, kvs: [0.049, 0.082, 0.130, 0.215, 0.246, 0.303, 0.335, 0.343] },
    { deviationK: 2, kvs: [0.049, 0.090, 0.150, 0.265, 0.330, 0.470, 0.590, 0.670] },
  ],
  fullOpenDeviationK: 4,
  fullOpenKvs: [0.049, 0.102, 0.185, 0.313, 0.420, 0.565, 0.740, 0.860],
};

/**
 * Heimeier V-exakt (Vorgänger des V-exact II, bis 2012): Voreinstellung in
 * sechs Stufen 1 … 6, Werkseinstellung 6.
 *
 * Quelle: Heimeier Katalog „Thermostat-Ventilunterteile" (01/2010), Technische
 * Daten V-exakt, DN 10/15. Das Datenblatt nennt je Stufe einen Bereich
 * kV min … max für die Regeldifferenz xp 0,4 … 1,0 K bzw. 0,5 … 2,0 K; die
 * Kurven verwenden den Wert bei 1 K bzw. 2 K (jeweils „max.").
 */
const HEIMEIER_V_EXAKT: ValveInsert = {
  id: 'HeimeierVexakt',
  name: 'Heimeier V-exakt (alt, bis 2012)',
  description: 'Vorgänger des V-exact II, Voreinstellung 1 … 6, voll offen (6) 0,73 m³/h – Katalog 2010',
  presetCount: 6,
  curves: [
    { deviationK: 1, kvs: [0.038, 0.076, 0.126, 0.180, 0.234, 0.262] },
    { deviationK: 2, kvs: [0.047, 0.098, 0.161, 0.234, 0.364, 0.468] },
  ],
  fullOpenDeviationK: 4,
  fullOpenKvs: [0.054, 0.104, 0.174, 0.247, 0.459, 0.730],
};

/**
 * Heimeier F-exakt: Feinsteinstellung 1 … 6 für kleine Heizkörper / kleine
 * Volumenströme (bis 2012).
 *
 * Quelle: Heimeier Katalog „Thermostat-Ventilunterteile" (01/2010), Technische
 * Daten F-exakt, DN 10/15 (Bereiche wie beim V-exakt, Wert bei 1 K bzw. 2 K).
 */
const HEIMEIER_F_EXAKT: ValveInsert = {
  id: 'HeimeierFexakt',
  name: 'Heimeier F-exakt (alt, Feinsteinstellung)',
  description: 'Feinsteinstellung 1 … 6 für kleine Volumenströme, voll offen (6) 0,35 m³/h – Katalog 2010',
  presetCount: 6,
  curves: [
    { deviationK: 1, kvs: [0.016, 0.038, 0.057, 0.095, 0.141, 0.215] },
    { deviationK: 2, kvs: [0.017, 0.041, 0.063, 0.111, 0.177, 0.316] },
  ],
  fullOpenDeviationK: 4,
  fullOpenKvs: [0.017, 0.041, 0.063, 0.114, 0.187, 0.350],
};

/**
 * Heimeier Standard: Thermostat-Ventilunterteil **ohne** Voreinstellung
 * (DN 15; DN 10 identisch bis auf kvs 1,25).
 *
 * Quelle: Heimeier Katalog „Thermostat-Ventilunterteile" (01/2010), Technische
 * Daten Standard: kV bei 1,0 / 1,5 / 2,0 / 2,5 / 3,0 K, kvs 1,35.
 */
const HEIMEIER_STANDARD: ValveInsert = {
  id: 'HeimeierStandard',
  name: 'Heimeier Standard (ohne Voreinstellung)',
  description: 'ohne Voreinstellung, DN 15, voll offen 1,35 m³/h – Katalog 2010',
  presetCount: 1,
  curves: [
    { deviationK: 1, kvs: [0.25] },
    { deviationK: 1.5, kvs: [0.37] },
    { deviationK: 2, kvs: [0.49] },
    { deviationK: 2.5, kvs: [0.58] },
    { deviationK: 3, kvs: [0.66] },
  ],
  fullOpenDeviationK: 4,
  fullOpenKvs: [1.35],
};

export const VALVE_INSERTS: ValveInsert[] = [
  AV9, DANFOSS_RA_N, OVENTROP_A, DANFOSS_RA_DV,
  HEIMEIER_V_EXACT_II, HEIMEIER_V_EXAKT, HEIMEIER_F_EXAKT, HEIMEIER_STANDARD,
  MANIFOLD_GENERIC, MANIFOLD_FLOWMETER,
];

/** Standard-Ventileinsatz für neue Auslegungen. */
export const DEFAULT_VALVE_INSERT_ID = AV9.id;

/** Standard-Regeldifferenz für die Auslegung der Voreinstellung [K]. */
export const DEFAULT_DESIGN_DEVIATION_K = 2;

/** Wenn ohne Ventileinsatz gerechnet wird (Altdaten): Proportionalbereich-Ersatz [K]. */
export const LEGACY_PROPORTIONAL_BAND_K = 2;

/**
 * Frühere IDs von Ventileinsätzen → aktuelle ID. Gespeicherte Projekte,
 * Share-Links und Snapshots können noch die alten IDs enthalten.
 */
export const LEGACY_VALVE_INSERT_IDS: Readonly<Record<string, string>> = {
  AV9: 'OventropAV9',
};

/** Aktuelle ID eines Ventileinsatzes (löst frühere IDs auf, siehe {@link LEGACY_VALVE_INSERT_IDS}). */
export function canonicalValveInsertId(id: string): string;
export function canonicalValveInsertId(id: string | undefined): string | undefined;
export function canonicalValveInsertId(id: string | undefined): string | undefined {
  if (!id) return id;
  return Object.prototype.hasOwnProperty.call(LEGACY_VALVE_INSERT_IDS, id) ? LEGACY_VALVE_INSERT_IDS[id] : id;
}

export function getValveInsert(id: string | undefined): ValveInsert | undefined {
  if (!id) return undefined;
  const canonical = canonicalValveInsertId(id);
  return VALVE_INSERTS.find(v => v.id === canonical);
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
 *
 * Wie {@link valveKvsAt} liefert die Funktion den wirksamen kV-Wert des
 * Ventils – also einschließlich des Elements vor dem Differenzdruckregler, das
 * nur greift, solange der Regler nicht regeln kann.
 */
export function valveFullOpenKvs(insert: ValveInsert, preset: number): number {
  const table = fullOpenTable(insert);
  return seriesKv(atPreset(insert, preset, idx => table[idx]), insert.upstreamKvs);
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

/** Gültige Voreinstellung: 1..presetCount, bei gestuften Einsätzen ganzzahlig. */
export function clampPreset(insert: ValveInsert, preset: number): number {
  const raw = Number.isFinite(preset) ? preset : insert.presetCount;
  return Math.min(insert.presetCount, Math.max(1, insert.stepless ? raw : Math.round(raw)));
}

/**
 * Wert einer Tabellengröße bei der Voreinstellung `preset`: bei gestuften
 * Einsätzen der Tabellenwert der Stufe, bei stufenlosen linear zwischen den
 * benachbarten Stützstellen interpoliert.
 */
function atPreset(insert: ValveInsert, preset: number, valueAt: (idx: number) => number): number {
  const p = clampPreset(insert, preset);
  const i0 = Math.floor(p) - 1;
  const t = p - 1 - i0;
  if (t <= 1e-12 || i0 + 1 >= insert.presetCount) return valueAt(i0);
  return valueAt(i0) + t * (valueAt(i0 + 1) - valueAt(i0));
}

/** kV-Wert aus einem hydraulischen Widerstand [Pa/(m³/s)²]. */
function kvFromResistance(resistance: number): number {
  return 3600 * Math.sqrt(1e5 / Math.max(resistance, 1e-12));
}

/** Hydraulischer Widerstand eines Elements mit dem kV-Wert [m³/h]. */
function resistanceOfKv(kVm3h: number): number {
  return 1e5 / Math.pow(kVm3h / 3600, 2);
}

/**
 * Reihenschaltung im Widerstandsraum: Widerstände addieren sich, kV-Werte nicht.
 *
 * Rechnerisch gilt das für jedes Element, das im Wasserweg vor oder hinter dem
 * Ventileinsatz liegt – auch für das Element, das den Druckverlust eines
 * Differenzdruckreglers beschreibt (siehe `upstreamKvs`).
 */
function seriesKv(kVm3h: number, extraKvs: number[] | undefined): number {
  if (!extraKvs || extraKvs.length === 0) return kVm3h;
  let R = resistanceOfKv(kVm3h);
  for (const k of extraKvs) if (k > 0) R += resistanceOfKv(k);
  return kvFromResistance(R);
}

/** Gesamtwiderstand der Elemente **vor** dem Differenzdruckregler [Pa/(m³/s)²]. */
function upstreamResistance(insert: ValveInsert): number {
  let R = 0;
  for (const k of insert.upstreamKvs ?? []) if (k > 0) R += resistanceOfKv(k);
  return R;
}

/**
 * kV-Wert des **Ventileinsatzes selbst** (ohne das Element vor dem
 * Differenzdruckregler), interpoliert zwischen den tabellierten Regelabweichungen.
 *
 * Stützstellen: 0 K → 0 (Ventil geschlossen), die tabellierten kV-Reihen und
 * „vollständig geöffnet" bei `fullOpenDeviationK`. Dazwischen linear, oberhalb
 * `fullOpenDeviationK` konstant auf dem voll-offen-Wert. Negative
 * Regelabweichungen (Raum wärmer als Sollwert) ergeben 0.
 */
function insertKvAt(insert: ValveInsert, preset: number, deviationK: number): number {
  return atPreset(insert, preset, idx => insertKvAtIndex(insert, idx, deviationK));
}

function insertKvAtIndex(insert: ValveInsert, idx: number, deviationK: number): number {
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
 * Wirksamer kV-Wert des **Ventils** (Ventileinsatz + Element vor dem Regler) bei
 * gegebener Regelabweichung.
 *
 * Nur dieser Wert beschreibt den hydraulischen Widerstand des Ventils, wenn der
 * Differenzdruckregler **nicht** regeln kann (Vordruck zu klein). Bei einem
 * Ventil mit `upstreamKvs` ist er kleiner als der kV-Wert des Einsatzes selbst –
 * das ist der Widerstand des Reglers, den dieser zum Durchlassen des
 * Volumenstroms braucht (siehe {@link valveRequiredUpstreamPressurePa}).
 *
 * Kann der Regler regeln, ist der Durchfluss dagegen allein durch den Einsatz
 * begrenzt ({@link valveRegulatedFlowM3h}).
 */
export function valveKvsAt(insert: ValveInsert, preset: number, deviationK: number): number {
  return seriesKv(insertKvAt(insert, preset, deviationK), insert.upstreamKvs);
}

/**
 * Druckverlust des Elements **vor** dem Differenzdruckregler [Pa] bei `flowM3h`.
 *
 * Das ist der Druck, den der Regler auf seiner Vorderseite über den Regeldruck
 * hinaus braucht, um diesen Volumenstrom durchzulassen:
 * $\Delta p_{vor} = (\dot V / k_{V,vor})^2 \cdot 1\,\text{bar}$.
 * Ohne `upstreamKvs` (also ohne Regler) ist der Verlust 0.
 */
export function valveUpstreamLossPa(insert: ValveInsert, flowM3h: number): number {
  const R = upstreamResistance(insert);
  if (R <= 0 || !(flowM3h > 0)) return 0;
  return R * Math.pow(flowM3h / 3600, 2);
}

/**
 * Mindest-Vordruck [Pa], den das Ventil braucht, damit der Differenzdruckregler
 * seinen Sollwert halten kann – **Regeldruck + Verlust vor dem Regler**:
 *
 * $$\Delta p_{nötig} = \Delta p_{reg} + (\dot V / k_{V,vor})^2 \cdot 1\,\text{bar}$$
 *
 * Weil der Verlust quadratisch mit dem Volumenstrom steigt, braucht das Ventil
 * bei großen Durchflüssen deutlich mehr Vordruck. Ohne Volumenstromangabe wird
 * die Reglergrenze selbst eingesetzt (der Druck, den das Ventil an seinem
 * Auslegungspunkt braucht). `undefined` = kein Differenzdruckregler.
 */
export function valveRequiredUpstreamPressurePa(
  insert: ValveInsert, preset: number, deviationK: number, flowM3h?: number,
): number | undefined {
  const dpReg = insert.regulatedDpPa;
  if (!dpReg || dpReg <= 0) return undefined;
  const flow = flowM3h ?? valveRegulatedFlowM3h(insert, preset, deviationK) ?? 0;
  return dpReg + valveUpstreamLossPa(insert, flow);
}

/**
 * Volumenstrom-Begrenzung durch einen **Differenzdruckregler** [m³/h].
 *
 * Der Regler hält `regulatedDpPa` über dem Ventileinsatz konstant – nur der
 * **Einsatz** sieht diesen Druck, deshalb wird hier der Einsatz-kV-Wert (ohne
 * das vorgeschaltete Element) verwendet. Der Volumenstrom ist damit auf
 * $k_{V,Einsatz} \cdot \sqrt{\Delta p_{reg} / 1\,\text{bar}}$
 * begrenzt und unabhängig vom Druck, der im Netz zur Verfügung steht.
 *
 * Der Regler kann diese Grenze nur halten, wenn vor dem Ventil zusätzlich der
 * Verlust des vorgeschalteten Elements ansteht (siehe
 * {@link valveRequiredUpstreamPressurePa}).
 * `undefined` = kein Regler vorhanden.
 */
export function valveRegulatedFlowM3h(
  insert: ValveInsert, preset: number, deviationK: number,
): number | undefined {
  const dpPa = insert.regulatedDpPa;
  if (!dpPa || dpPa <= 0) return undefined;
  return insertKvAt(insert, preset, deviationK) * Math.sqrt(dpPa / 1e5);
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
 * Volumenstrom, den das Ventil bei einer verfügbaren Druckdifferenz
 * `availablePressurePa` durchlässt [m³/h].
 *
 * - ohne Differenzdruckregler: $Q = k_V \cdot \sqrt{\Delta p / 1\,\text{bar}}$
 * - mit Differenzdruckregler: der kleinere Wert aus dieser Beziehung und der
 *   Reglergrenze (siehe {@link valveRegulatedFlowM3h}).
 *
 * Beide Schreibweisen sind gleichbedeutend: Der Regler hält seine Grenze nur,
 * wenn vor dem Ventil
 * $\Delta p_{nötig} = \Delta p_{reg} + (\dot V/k_{V,vor})^2 \cdot 1\,\text{bar}$
 * ansteht. Setzt man dort die Reglergrenze ein und formt um, erhält man genau
 * $k_{V,Einsatz} \le \dot V \big/ \sqrt{(\Delta p - \Delta p_{reg})/1\,\text{bar}}$,
 * also dieselbe Bedingung wie das Minimum aus Reihenschaltung und Grenze
 * (nachgerechnet in `valveTypes.test.ts`). Reicht der Vordruck nicht, ist der
 * Regler offen und es gilt die reine Reihenschaltung aus Einsatz und
 * vorgeschaltetem Element.
 */
export function valveDesignFlowM3h(
  insert: ValveInsert, preset: number, deviationK: number, availablePressurePa: number,
): number {
  const staticFlow = valveKvsAt(insert, preset, deviationK) * Math.sqrt(Math.max(0, availablePressurePa) / 1e5);
  const cap = valveRegulatedFlowM3h(insert, preset, deviationK);
  return cap === undefined ? staticFlow : Math.min(staticFlow, cap);
}

/**
 * Kleinste Voreinstellung, deren kV-Wert bei `deviationK` den geforderten Wert
 * erreicht. Reicht keine Stufe aus, wird die größte Voreinstellung geliefert
 * (die Voreinstellung wird damit niemals unterdimensioniert gewählt).
 *
 * Für Ventile mit Differenzdruckregler ist nicht der kV-Wert des Einsatzes
 * maßgebend, sondern der Volumenstrom, den der Regler freigibt: Der Einsatz
 * sieht immer nur den Regeldruck. Deshalb wird intern in Volumenströmen
 * verglichen (siehe {@link valveDesignFlowM3h}).
 */
export function designValvePreset(
  insert: ValveInsert,
  requiredKv: number,
  deviationK: number,
  availablePressurePa = 1e5,
): number {
  if (!(requiredKv > 0)) return 1;
  const requiredFlow = requiredKv * Math.sqrt(Math.max(0, availablePressurePa) / 1e5);
  if (insert.stepless) {
    // stufenlos: kleinste Stellung, die den Volumenstrom erreicht (auf 0,01 aufgerundet)
    const flowAt = (p: number) => valveDesignFlowM3h(insert, p, deviationK, availablePressurePa);
    if (flowAt(1) >= requiredFlow) return 1;
    if (flowAt(insert.presetCount) < requiredFlow) return insert.presetCount;
    let lo = 1, hi = insert.presetCount;
    for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; if (flowAt(m) >= requiredFlow) hi = m; else lo = m; }
    return Math.min(insert.presetCount, Math.ceil(hi * 100 - 1e-9) / 100);
  }
  for (const p of valvePresets(insert)) {
    if (valveDesignFlowM3h(insert, p, deviationK, availablePressurePa) >= requiredFlow) return p;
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

/**
 * Anzeige der Einstellung eines Ventils: Stufe bei gestuften Einsätzen; bei
 * stufenlosen der einzustellende Durchfluss in l/min, falls bekannt
 * (`flowSettingLpm` aus der Auslegung), sonst die Stellung.
 */
export function formatValveSetting(insert: ValveInsert, preset: number | undefined, flowSettingLpm?: number): string {
  const p = clampPreset(insert, preset ?? insert.presetCount);
  if (!insert.stepless) return String(p);
  if (flowSettingLpm !== undefined && Number.isFinite(flowSettingLpm)) return `${flowSettingLpm.toFixed(2).replace('.', ',')} l/min`;
  return `Stellung ${p.toFixed(2).replace('.', ',')}`;
}
