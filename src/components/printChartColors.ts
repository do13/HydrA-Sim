/**
 * Farben der Diagramme im Druckbericht (auf Farbfehlsichtigkeit geprüft):
 * Vorlauf rot, Rücklauf blau, Mischer-Vorlauf grün (zweiter Mischer gelb),
 * Leistung orange. Raumabweichung: blau = zu kalt, rot = zu warm, grau = im
 * Toleranzband.
 */
export const SERIES_COLORS = {
  supply: '#ec4647',
  return: '#257de0',
  mixers: ['#008a17', '#f2a600'],
  power: '#f47230',
  cold: '#257de0',
  warm: '#ec4647',
  ok: '#8c8c8c',
};
