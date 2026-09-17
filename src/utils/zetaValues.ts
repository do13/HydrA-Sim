/** Common zeta (ζ) values for pipe fittings and junctions
 *  ζ = local resistance coefficient (dimensionless)
 *  Pressure drop: Δp_local = ζ · (ρ/2) · v²
 */

export interface ZetaOption {
  label: string;
  value: number;
  description?: string;
}

export interface ZetaTemplate {
  label: string;
  value: number;
}

/** Pipe fitting templates for addable buttons */
export const ZETA_ADDABLES: ZetaTemplate[] = [
  { label: 'Bogen 90° (0.5)', value: 0.5 },
  { label: 'Bogen 45° (0.2)', value: 0.2 },
  { label: 'Ventil (offen) (0.05)', value: 0.05 },
  { label: 'Ventil (halb) (5.0)', value: 5.0 },
  { label: 'Rückschlag (2.0)', value: 2.0 },
  { label: 'Siebfilter (10.0)', value: 10.0 },
  { label: 'T-Durchgang (0.4)', value: 0.4 },
  { label: 'T-Abzweig (1.0)', value: 1.0 },
  { label: 'Kreuz-Durchgang (0.6)', value: 0.6 },
  { label: 'Kreuz-Abzweig (1.2)', value: 1.2 },
];

/** Add a template value to current zeta (clamped to 0-100) */
export function addZetaTemplate(current: number, templateValue: number): number {
  const sum = (current ?? 0) + templateValue;
  return Math.max(0, Math.min(100, sum)); // Clamp to valid range
}

/** Get recommended zeta value for a common fitting type */
export function getZetaForFitting(type: 'pipe-90-sharp' | 'pipe-45' | 'pipe-smooth' | 'tee-straight' | 'tee-branch'): number {
  const map: Record<string, number> = {
    'pipe-90-sharp': 0.9,
    'pipe-45': 0.2,
    'pipe-smooth': 0.3,
    'tee-straight': 0.4,
    'tee-branch': 1.0,
  };
  return map[type] ?? 0;
}
