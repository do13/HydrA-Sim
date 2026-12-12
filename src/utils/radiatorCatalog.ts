/**
 * Herstellertabellen für Flach-/Profilheizkörper (Kompakt-, Ventil-,
 * Universalheizkörper): Normwärmeleistung nach EN 442 bei 75/65/20 °C je
 * Meter Baulänge und Heizkörperexponent n, je Bauhöhe und Typ.
 *
 * Die Leistung ist (bis auf die Seitenteile, < 1–2 %) proportional zur
 * Baulänge – jede Länge ist daher zulässig. Bauhöhen dagegen nur so, wie sie
 * in der Tabelle stehen.
 *
 * Typbezeichnung: erste Ziffer = Anzahl Platten, zweite = Anzahl
 * Konvektionsbleche (10 = eine Platte ohne Konvektor … 33 = drei Platten mit
 * drei Konvektoren). Kermis „12" entspricht dem „21" der anderen Hersteller.
 */
import type { RadiatorCatalogSelection } from '../types';

/** [W/m bei 75/65/20 °C, Exponent n] */
export type CatalogEntry = readonly [wPerM: number, n: number];

export interface RadiatorMaker {
  id: string;
  name: string;
  /** Herkunft der Werte (Dokument, Stand). */
  source: string;
  /** Bauhöhe [mm] → Typ → Kennwerte */
  table: Record<number, Record<string, CatalogEntry>>;
}

/** Zeilenweise Kurzschreibweise: "Höhe Typ W/m n | …" */
function parseTable(rows: string): RadiatorMaker['table'] {
  const t: RadiatorMaker['table'] = {};
  for (const r of rows.split(/[|\n]/).map(s => s.trim()).filter(Boolean)) {
    const [h, typ, w, n] = r.split(/\s+/);
    (t[Number(h)] ??= {})[typ] = [Number(w), Number(n)];
  }
  return t;
}

const KERMI: RadiatorMaker = {
  id: 'kermi',
  name: 'Kermi therm-x2 Profil-K/-V',
  source: 'Kermi therm-x2 Flachheizkörper Technik (11/2021), „Registrierte Leistungsdaten"',
  table: parseTable(`
    200 22 678 1.2828 | 200 33 998 1.2850
    300 10 335 1.2361 | 300 11 551 1.2196 | 300 12 720 1.2731 | 300 22 959 1.2776 | 300 33 1300 1.2671
    400 10 425 1.2550 | 400 11 697 1.2371 | 400 12 894 1.2810 | 400 22 1207 1.2827 | 400 33 1633 1.2736
    500 10 514 1.2739 | 500 11 840 1.2546 | 500 12 1063 1.2889 | 500 22 1441 1.2879 | 500 33 1944 1.2801
    600 10 602 1.2928 | 600 11 979 1.2721 | 600 12 1229 1.2969 | 600 22 1666 1.2930 | 600 33 2236 1.2866
    750 10 736 1.2932 | 750 11 1185 1.2833 | 750 12 1475 1.3156 | 750 22 1987 1.3000 | 750 33 2645 1.2967
    900 10 872 1.2935 | 900 11 1390 1.3044 | 900 12 1723 1.3343 | 900 22 2295 1.3069 | 900 33 3023 1.3068`),
};

const BUDERUS: RadiatorMaker = {
  id: 'buderus',
  name: 'Buderus Logatrend C-/VC-Profil',
  source: 'Buderus Planungsunterlage Logatrend 6721814245 (03/2020), Flachheizkörper',
  table: parseTable(`
    300 10 340 1.3396 | 300 11 554 1.2806 | 300 20 576 1.2764 | 300 21 765 1.2748 | 300 22 979 1.3028 | 300 30 837 1.2851 | 300 33 1422 1.2882
    400 10 442 1.3195 | 400 11 706 1.2830 | 400 20 710 1.2804 | 400 21 949 1.2858 | 400 22 1221 1.3056 | 400 30 1043 1.2962 | 400 33 1766 1.2984
    500 10 541 1.2993 | 500 11 853 1.2853 | 500 20 843 1.2843 | 500 21 1127 1.2967 | 500 22 1456 1.3084 | 500 30 1241 1.3072 | 500 33 2093 1.3085
    600 10 636 1.2792 | 600 11 997 1.2877 | 600 20 979 1.2883 | 600 21 1302 1.3077 | 600 22 1688 1.3112 | 600 30 1436 1.3183 | 600 33 2410 1.3186
    900 10 902 1.2956 | 900 11 1418 1.2980 | 900 20 1417 1.2929 | 900 21 1820 1.3368 | 900 22 2377 1.3331 | 900 30 2014 1.3159 | 900 33 3322 1.3304`),
};

const VIESSMANN: RadiatorMaker = {
  id: 'viessmann',
  name: 'Viessmann Vitoset Kompakt',
  source: 'Viessmann Technische Angaben Kompaktheizkörper (04/2013)',
  table: parseTable(`
    300 22 1063 1.3591 | 300 33 1521 1.3613
    400 22 1236 1.3108 | 400 33 1723 1.3127
    500 20 880 1.2999 | 500 21 1165 1.2992 | 500 22 1497 1.3158 | 500 33 2067 1.3162
    600 11 994 1.3000 | 600 20 1029 1.3029 | 600 21 1354 1.2992 | 600 22 1736 1.3208 | 600 33 2387 1.3196
    900 20 1468 1.3143 | 900 21 1861 1.3193 | 900 22 2324 1.3215 | 900 33 3211 1.3427`),
};

const HM_ROWS = `
    200 22 744 1.3400 | 200 33 1112 1.3663
    350 21 900 1.3000 | 350 22 1184 1.3861 | 350 33 1757 1.4017
    500 20 842 1.3296 | 500 21 1085 1.3101 | 500 22 1397 1.3151 | 500 33 2050 1.3276
    600 20 980 1.3413 | 600 21 1248 1.3208 | 600 22 1647 1.3428 | 600 33 2339 1.3372
    900 20 1388 1.3246 | 900 21 1761 1.3190 | 900 22 2291 1.3463 | 900 33 3213 1.3426`;

const HM: RadiatorMaker = {
  id: 'hm',
  name: 'HM Galant',
  source: 'HM Heizkörper Produktbeschreibung GALANT (06/2025), Werte bezogen auf 1000 mm',
  table: parseTable(HM_ROWS),
};

/**
 * HD24 (Eigenmarke heizungsdiscount24): die Datenblätter nennen keine
 * Leistung. Bautiefen (76/106/161 mm), Nabenabstand (Bauhöhe − 55 mm) und
 * Sickenabstand 33⅓ stimmen mit HM Galant überein → HM-Werte. Die bei HM
 * fehlende Bauhöhe 300 mm ist linear zwischen HM 200 und 350 interpoliert
 * (passt zu Viessmann 300: 1063 / 1521 W/m).
 */
const HD24: RadiatorMaker = {
  id: 'hd24',
  name: 'HD24 (Werte wie HM Galant)',
  source: 'HD24-Datenblätter ohne Leistungsangabe; Bauweise wie HM Galant → HM-Werte (06/2025), 300 mm interpoliert',
  table: (() => {
    const hm = parseTable(HM_ROWS);
    const lerp = (a: CatalogEntry, b: CatalogEntry, f: number): CatalogEntry =>
      [Math.round(a[0] + (b[0] - a[0]) * f), Math.round((a[1] + (b[1] - a[1]) * f) * 1e4) / 1e4];
    const f = (300 - 200) / (350 - 200);
    return {
      300: { '22': lerp(hm[200]['22'], hm[350]['22'], f), '33': lerp(hm[200]['33'], hm[350]['33'], f) },
      500: hm[500], 600: hm[600], 900: hm[900],
    };
  })(),
};

const PURMO: RadiatorMaker = {
  id: 'purmo',
  name: 'Purmo Compact',
  source: 'Purmo Compact Datenblatt DK (10/2018), K- und n-Werte, Φn bei Δt 50 K',
  table: parseTable(`
    300 11 546 1.2981 | 300 21 761 1.2803 | 300 22 961 1.3094 | 300 33 1347 1.3140
    400 11 711 1.3026 | 400 21 963 1.2940 | 400 22 1221 1.3182 | 400 33 1699 1.3255
    500 11 868 1.3070 | 500 21 1156 1.3076 | 500 22 1470 1.3270 | 500 33 2035 1.3371
    600 11 1018 1.3115 | 600 21 1340 1.3213 | 600 22 1709 1.3358 | 600 33 2356 1.3486
    900 11 1427 1.3170 | 900 21 1861 1.3390 | 900 22 2388 1.3561 | 900 33 3260 1.3600`),
};

export const RADIATOR_MAKERS: RadiatorMaker[] = [BUDERUS, HD24, HM, KERMI, PURMO, VIESSMANN];

/** Hersteller unbekannt: Mittelwert aller Hersteller, die Höhe und Typ führen. */
export const UNKNOWN_MAKER_ID = 'generic';

function genericTable(): RadiatorMaker['table'] {
  const acc: Record<number, Record<string, CatalogEntry[]>> = {};
  // HD24 ist eine Kopie von HM und zählt nicht doppelt.
  for (const m of RADIATOR_MAKERS.filter(m => m.id !== 'hd24')) {
    for (const [h, types] of Object.entries(m.table)) {
      for (const [typ, e] of Object.entries(types)) {
        // Kermis Typ 12 entspricht Typ 21.
        ((acc[Number(h)] ??= {})[typ === '12' ? '21' : typ] ??= []).push(e);
      }
    }
  }
  const t: RadiatorMaker['table'] = {};
  for (const [h, types] of Object.entries(acc)) {
    for (const [typ, list] of Object.entries(types)) {
      if (list.length < 2) continue; // nur, wo es wirklich ein Mittel gibt
      const w = list.reduce((s, e) => s + e[0], 0) / list.length;
      const n = list.reduce((s, e) => s + e[1], 0) / list.length;
      (t[Number(h)] ??= {})[typ] = [Math.round(w), Math.round(n * 1e4) / 1e4];
    }
  }
  return t;
}

const GENERIC: RadiatorMaker = {
  id: UNKNOWN_MAKER_ID,
  name: 'Hersteller unbekannt (Mittelwert)',
  source: 'Mittelwert aus Buderus, HM, Kermi, Purmo und Viessmann',
  table: genericTable(),
};

export const RADIATOR_MAKER_OPTIONS: RadiatorMaker[] = [GENERIC, ...RADIATOR_MAKERS];

export function getRadiatorMaker(id: string | undefined): RadiatorMaker | undefined {
  return RADIATOR_MAKER_OPTIONS.find(m => m.id === id);
}

const TYPE_ORDER = ['10', '11', '12', '20', '21', '22', '30', '33'];

/** Typen, die der Hersteller in irgendeiner Bauhöhe führt (sortiert). */
export function makerTypes(m: RadiatorMaker): string[] {
  const s = new Set<string>();
  for (const types of Object.values(m.table)) for (const t of Object.keys(types)) s.add(t);
  return TYPE_ORDER.filter(t => s.has(t));
}

/** Bauhöhen [mm], in denen der Hersteller den Typ führt (aufsteigend). */
export function makerHeights(m: RadiatorMaker, type: string): number[] {
  return Object.keys(m.table).map(Number).filter(h => m.table[h][type]).sort((a, b) => a - b);
}

export const DEFAULT_CATALOG_SELECTION: RadiatorCatalogSelection = {
  maker: UNKNOWN_MAKER_ID, type: '22', heightMm: 600, lengthMm: 1000,
};

/**
 * Bringt eine Auswahl auf eine gültige Kombination: unbekannter Hersteller →
 * Mittelwert; Typ nicht vorhanden → 22 bzw. erster Typ (Kermi: 21 ↔ 12);
 * Bauhöhe nicht vorhanden → nächstliegende.
 */
export function resolveCatalogSelection(sel: Partial<RadiatorCatalogSelection>): RadiatorCatalogSelection {
  const m = getRadiatorMaker(sel.maker) ?? GENERIC;
  const types = makerTypes(m);
  let type = sel.type ?? DEFAULT_CATALOG_SELECTION.type;
  if (!types.includes(type)) {
    const alias = type === '21' ? '12' : type === '12' ? '21' : undefined;
    type = alias && types.includes(alias) ? alias : types.includes('22') ? '22' : types[0];
  }
  const heights = makerHeights(m, type);
  const want = sel.heightMm ?? DEFAULT_CATALOG_SELECTION.heightMm;
  const heightMm = heights.reduce((best, h) => (Math.abs(h - want) < Math.abs(best - want) ? h : best), heights[0]);
  const lengthMm = Math.max(100, Math.round(sel.lengthMm ?? DEFAULT_CATALOG_SELECTION.lengthMm));
  return { maker: m.id, type, heightMm, lengthMm };
}

export interface CatalogRating {
  /** Normwärmeleistung 75/65/20 °C [W] */
  nominalPower: number;
  exponent: number;
  wPerM: number;
  maker: RadiatorMaker;
  selection: RadiatorCatalogSelection;
}

/** Normleistung und Exponent für die (ggf. korrigierte) Auswahl. */
export function catalogRating(sel: Partial<RadiatorCatalogSelection>): CatalogRating {
  const selection = resolveCatalogSelection(sel);
  const maker = getRadiatorMaker(selection.maker)!;
  const [wPerM, exponent] = maker.table[selection.heightMm][selection.type];
  return {
    nominalPower: Math.round(wPerM * selection.lengthMm / 1000),
    exponent,
    wPerM,
    maker,
    selection,
  };
}

/** Kurzbezeichnung, z. B. „Typ 22 · 600 × 1200". */
export function catalogLabel(sel: RadiatorCatalogSelection): string {
  return `Typ ${sel.type} · ${sel.heightMm} × ${sel.lengthMm}`;
}
