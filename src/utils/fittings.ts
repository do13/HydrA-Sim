/**
 * Abgleich-Armaturen mit Voreinstellung über Umdrehungen:
 *
 * - **Rücklaufverschraubungen** (am Heizkörper, in Reihe zum Thermostatventil):
 *   gleichen Heizkörper ab, deren Thermostatventil keine Voreinstellung hat.
 * - **Strangregulierventile** (in einer Leitung): begrenzen den Volumenstrom
 *   eines Strangs bzw. Heizkreises.
 *
 * Kennlinie: kV-Wert [m³/h] über der Einstellung (Umdrehungen ab geschlossen),
 * zwischen den Tabellenpunkten linear interpoliert. Werte aus den
 * Herstellerdatenblättern (siehe `source`).
 */
import type { FittingSetting } from '../types';

export type FittingKind = 'lockshield' | 'balancing';

export interface Fitting {
  id: string;
  kind: FittingKind;
  name: string;
  description: string;
  source: string;
  /** Einstellungen [Umdrehungen], aufsteigend; der letzte Wert = voll offen. */
  settings: number[];
  /** kV-Werte [m³/h] zu `settings`. */
  kv: number[];
  /** Ablesegenauigkeit der Einstellung [Umdrehungen] (Auslegung rundet darauf). */
  step: number;
}

const lockshield = (id: string, name: string, description: string, source: string,
  settings: number[], kv: number[], step = 0.25): Fitting =>
  ({ id, kind: 'lockshield', name, description, source, settings, kv, step });
const balancing = (id: string, name: string, description: string, source: string,
  settings: number[], kv: number[], step = 0.1): Fitting =>
  ({ id, kind: 'balancing', name, description, source, settings, kv, step });

const HALF_TURNS_05_4 = [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4];
const HALF_TURNS_05_7 = [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6, 6.5, 7];
const DANFOSS_TURNS = [0.25, 0.5, 0.75, 1, 1.5, 2, 2.5, 3, 3.5, 4];

export const FITTINGS: Fitting[] = [
  // ── Rücklaufverschraubungen ────────────────────────────────────────────────
  lockshield('HeimeierRegulux', 'Heimeier Regulux',
    'Rücklaufverschraubung, 0 … 4 Umdrehungen, kvs 1,31',
    'IMI Heimeier Datenblatt Regulux (4200-01.483 ed. 3, 04/2019), Diagramm',
    [0, 0.5, 1, 2, 3, 4], [0.09, 0.19, 0.30, 0.65, 1.01, 1.31]),
  lockshield('HeimeierRegutecDN15', 'Heimeier Regutec DN 15',
    'Rücklaufverschraubung, 0,25 … 3,5 Umdrehungen, 4 = voll offen (kvs 1,74)',
    'IMI Heimeier Datenblatt Regutec (4230-01.483 ed. 3, 01/2020)',
    [0.25, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4], [0.22, 0.37, 0.62, 0.92, 1.22, 1.43, 1.57, 1.68, 1.74]),
  lockshield('HeimeierRegutecDN10', 'Heimeier Regutec DN 10',
    'Rücklaufverschraubung, 0,25 … 3,5 Umdrehungen, 4 = voll offen (kvs 1,68)',
    'IMI Heimeier Datenblatt Regutec (4230-01.483 ed. 3, 01/2020)',
    [0.25, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4], [0.22, 0.37, 0.62, 0.92, 1.19, 1.36, 1.47, 1.58, 1.68]),
  lockshield('DanfossRLVDN15', 'Danfoss RLV 15',
    'Rücklaufverschraubung, 0,25 … 4 Umdrehungen, 4,5 = voll offen (kvs 2,5)',
    'Danfoss Datenblatt RLV (AI010786403349de)',
    [...DANFOSS_TURNS, 4.5], [0.2, 0.4, 0.5, 0.65, 1.0, 1.3, 1.7, 1.9, 2.1, 2.3, 2.5]),
  lockshield('DanfossRLVDN10', 'Danfoss RLV 10',
    'Rücklaufverschraubung, 0,25 … 4 Umdrehungen (kvs 1,8)',
    'Danfoss Datenblatt RLV (AI010786403349de)',
    DANFOSS_TURNS, [0.15, 0.35, 0.45, 0.6, 0.9, 1.2, 1.5, 1.6, 1.7, 1.8]),
  lockshield('DanfossRLVSDN15', 'Danfoss RLV-S 15',
    'Rücklaufverschraubung, 0,25 … 4 Umdrehungen, 4,5 = voll offen (kvs 2,2)',
    'Danfoss Datenblatt RLV-S (AI000086403230de)',
    [...DANFOSS_TURNS, 4.5], [0.20, 0.40, 0.60, 0.80, 1.05, 1.25, 1.40, 1.55, 1.70, 1.80, 2.20]),
  lockshield('DanfossRLVSDN10', 'Danfoss RLV-S 10',
    'Rücklaufverschraubung, 0,25 … 4 Umdrehungen, 4,5 = voll offen (kvs 1,5)',
    'Danfoss Datenblatt RLV-S (AI000086403230de)',
    [...DANFOSS_TURNS, 4.5], [0.15, 0.30, 0.45, 0.55, 0.75, 0.9, 1.0, 1.15, 1.25, 1.35, 1.50]),

  // ── Strangregulierventile ──────────────────────────────────────────────────
  balancing('IMISTADDN15', 'IMI TA STAD DN 15',
    'Strangregulierventil (PN 25), 0,5 … 4 Umdrehungen, kvs 2,56',
    'IMI TA Datenblatt STAD PN 25 (2020)',
    HALF_TURNS_05_4, [0.136, 0.226, 0.347, 0.618, 0.931, 1.46, 2.07, 2.56]),
  balancing('IMISTADDN20', 'IMI TA STAD DN 20',
    'Strangregulierventil (PN 25), 0,5 … 4 Umdrehungen, kvs 5,39',
    'IMI TA Datenblatt STAD PN 25 (2020)',
    HALF_TURNS_05_4, [0.533, 0.781, 1.22, 1.95, 2.71, 3.71, 4.51, 5.39]),
  balancing('IMISTADDN25', 'IMI TA STAD DN 25',
    'Strangregulierventil (PN 25), 0,5 … 4 Umdrehungen, kvs 8,59',
    'IMI TA Datenblatt STAD PN 25 (2020)',
    HALF_TURNS_05_4, [0.599, 1.03, 2.13, 3.64, 5.26, 6.65, 7.79, 8.59]),
  balancing('IMISTADoldDN15', 'IMI TA STAD DN 15 (ältere Ausführung PN 20)',
    'Strangregulierventil, 0,5 … 4 Umdrehungen, kvs 2,52',
    'TA Technical Guide STAD (PN 20)',
    HALF_TURNS_05_4, [0.127, 0.212, 0.314, 0.571, 0.877, 1.38, 1.98, 2.52]),
  balancing('IMISTADoldDN20', 'IMI TA STAD DN 20 (ältere Ausführung PN 20)',
    'Strangregulierventil, 0,5 … 4 Umdrehungen, kvs 5,70',
    'TA Technical Guide STAD (PN 20)',
    HALF_TURNS_05_4, [0.511, 0.757, 1.19, 1.90, 2.80, 3.87, 4.75, 5.70]),
  balancing('IMISTADoldDN25', 'IMI TA STAD DN 25 (ältere Ausführung PN 20)',
    'Strangregulierventil, 0,5 … 4 Umdrehungen, kvs 8,70',
    'TA Technical Guide STAD (PN 20)',
    HALF_TURNS_05_4, [0.60, 1.03, 2.10, 3.62, 5.30, 6.90, 8.00, 8.70]),
  balancing('OventropVTRDN15', 'Oventrop Hydrocontrol VTR DN 15',
    'Strangregulierventil, 0,5 … 7 Umdrehungen (Einstellung < 1 vermeiden), kvs 3,88',
    'Oventrop Katalog Hydrocontrol VTR PN 16/PN 25 (2020)',
    HALF_TURNS_05_7, [0.34, 0.46, 0.57, 0.72, 0.98, 1.34, 1.70, 2.05, 2.38, 2.70, 3.06, 3.40, 3.72, 3.88]),
  balancing('OventropVTRDN20', 'Oventrop Hydrocontrol VTR DN 20',
    'Strangregulierventil, 0,5 … 7 Umdrehungen (Einstellung < 1 vermeiden), kvs 5,71',
    'Oventrop Katalog Hydrocontrol VTR PN 16/PN 25 (2020)',
    HALF_TURNS_05_7, [0.50, 0.72, 0.93, 1.14, 1.35, 1.60, 2.04, 2.58, 3.12, 3.65, 4.27, 4.89, 5.44, 5.71]),
];

export function getFitting(id: string | undefined): Fitting | undefined {
  return FITTINGS.find(f => f.id === id);
}

export function fittingsOfKind(kind: FittingKind): Fitting[] {
  return FITTINGS.filter(f => f.kind === kind);
}

export const fittingMinSetting = (f: Fitting): number => f.settings[0];
export const fittingMaxSetting = (f: Fitting): number => f.settings[f.settings.length - 1];

/** kV-Wert [m³/h] bei der Einstellung (linear interpoliert, auf den Bereich begrenzt). */
export function fittingKv(f: Fitting, setting: number): number {
  const s = f.settings, k = f.kv;
  if (!(setting > s[0])) return k[0];
  for (let i = 1; i < s.length; i++) {
    if (setting <= s[i]) return k[i - 1] + (k[i] - k[i - 1]) * (setting - s[i - 1]) / (s[i] - s[i - 1]);
  }
  return k[k.length - 1];
}

/** kV-Wert einer eingebauten Armatur, `undefined` wenn keine (bekannte) gesetzt ist. */
export function fittingSettingKv(fs: FittingSetting | undefined): number | undefined {
  const f = getFitting(fs?.type);
  if (!f || !fs) return undefined;
  return fittingKv(f, fs.setting ?? fittingMaxSetting(f));
}

/**
 * Kleinste Einstellung (auf `step` gerastert), deren kV-Wert den Bedarf deckt;
 * reicht auch „voll offen" nicht, wird voll offen gewählt.
 */
export function designFittingSetting(f: Fitting, kvRequired: number): number {
  const lo = fittingMinSetting(f), hi = fittingMaxSetting(f);
  if (!(kvRequired > f.kv[0])) return lo;
  if (kvRequired >= f.kv[f.kv.length - 1]) return hi;
  const n = Math.round((hi - lo) / f.step);
  for (let i = 0; i <= n; i++) {
    const s = Math.min(hi, Math.round((lo + i * f.step) * 1000) / 1000);
    if (fittingKv(f, s) >= kvRequired - 1e-12) return s;
  }
  return hi;
}

/** Anzeige der Einstellung, z. B. „2,5 U". */
export function formatFittingSetting(setting: number): string {
  return `${setting.toFixed(2).replace(/0$/, '').replace(/\.0$/, '').replace('.', ',')} U`;
}
