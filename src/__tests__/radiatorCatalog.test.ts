/**
 * Heizkörper nach Bauart: Herstellertabellen (W/m bei 75/65/20 °C, n),
 * Längenskalierung, Mittelwert „Hersteller unbekannt", HD24 = HM.
 */
import { describe, it, expect } from 'vitest';
import {
  RADIATOR_MAKERS, RADIATOR_MAKER_OPTIONS, UNKNOWN_MAKER_ID, getRadiatorMaker,
  makerTypes, makerHeights, resolveCatalogSelection, catalogRating, catalogLabel,
} from '../utils/radiatorCatalog';

describe('Heizkörper-Herstellertabellen', () => {
  it('Stichproben aus den Herstellerunterlagen', () => {
    expect(getRadiatorMaker('buderus')!.table[600]['22']).toEqual([1688, 1.3112]);
    expect(getRadiatorMaker('kermi')!.table[600]['22']).toEqual([1666, 1.2930]);
    expect(getRadiatorMaker('viessmann')!.table[900]['33']).toEqual([3211, 1.3427]);
    expect(getRadiatorMaker('hm')!.table[500]['33']).toEqual([2050, 1.3276]);
    expect(getRadiatorMaker('purmo')!.table[600]['11']).toEqual([1018, 1.3115]);
  });

  it('alle Werte sind plausibel und steigen mit der Bauhöhe', () => {
    for (const m of RADIATOR_MAKER_OPTIONS) {
      for (const t of makerTypes(m)) {
        const hs = makerHeights(m, t);
        expect(hs.length).toBeGreaterThan(0);
        for (let i = 0; i < hs.length; i++) {
          const [w, n] = m.table[hs[i]][t];
          expect(w).toBeGreaterThan(100);
          expect(n).toBeGreaterThan(1.15);
          expect(n).toBeLessThan(1.45);
          if (i > 0) expect(w).toBeGreaterThan(m.table[hs[i - 1]][t][0]);
        }
      }
    }
  });

  it('mehr Platten/Konvektoren → mehr Leistung (gleiche Höhe)', () => {
    const b = getRadiatorMaker('buderus')!;
    for (const h of makerHeights(b, '22')) {
      const w = (t: string) => b.table[h][t][0];
      expect(w('10')).toBeLessThan(w('11'));
      expect(w('11')).toBeLessThan(w('21'));
      expect(w('21')).toBeLessThan(w('22'));
      expect(w('22')).toBeLessThan(w('33'));
    }
  });

  it('Leistung ist proportional zur Baulänge (auch Längen außerhalb des Lieferprogramms)', () => {
    const r1 = catalogRating({ maker: 'hd24', type: '33', heightMm: 500, lengthMm: 1000 });
    const r2 = catalogRating({ maker: 'hd24', type: '33', heightMm: 500, lengthMm: 2000 });
    expect(r1.nominalPower).toBe(2050);
    expect(r2.nominalPower).toBe(4100);
    expect(r2.exponent).toBe(1.3276);
    expect(catalogRating({ maker: 'kermi', type: '22', heightMm: 600, lengthMm: 1250 }).nominalPower).toBe(2083);
  });

  it('HD24: Werte wie HM, 300 mm zwischen HM 200 und 350 interpoliert', () => {
    const hd = getRadiatorMaker('hd24')!, hm = getRadiatorMaker('hm')!;
    for (const h of [500, 600, 900]) expect(hd.table[h]).toEqual(hm.table[h]);
    expect(hd.table[300]['22'][0]).toBe(1037);
    expect(hd.table[300]['33'][0]).toBe(1542);
    expect(makerHeights(hd, '22')).toEqual([300, 500, 600, 900]);
  });

  it('Hersteller unbekannt: Mittelwert ohne HD24-Doppelzählung, Kermi 12 zählt als 21', () => {
    const g = getRadiatorMaker(UNKNOWN_MAKER_ID)!;
    const makers = RADIATOR_MAKERS.filter(m => m.id !== 'hd24' && m.table[600]?.['22']);
    const mean = makers.reduce((s, m) => s + m.table[600]['22'][0], 0) / makers.length;
    expect(makers).toHaveLength(5);
    expect(g.table[600]['22'][0]).toBe(Math.round(mean));
    // 600/21: Buderus, Viessmann, HM, Purmo + Kermi 12
    const w21 = [1302, 1354, 1248, 1340, 1229];
    expect(g.table[600]['21'][0]).toBe(Math.round(w21.reduce((a, b) => a + b) / w21.length));
    expect(makerTypes(g)).not.toContain('12');
  });

  it('ungültige Auswahl wird auf die nächste gültige Kombination gebracht', () => {
    // Kermi hat keinen Typ 21 → 12
    expect(resolveCatalogSelection({ maker: 'kermi', type: '21', heightMm: 600, lengthMm: 1000 }).type).toBe('12');
    // HM hat kein 400 mm → nächstliegend 350
    expect(resolveCatalogSelection({ maker: 'hm', type: '22', heightMm: 400, lengthMm: 1000 }).heightMm).toBe(350);
    // HD24 hat keinen Typ 10 → 22
    expect(resolveCatalogSelection({ maker: 'hd24', type: '10', heightMm: 600, lengthMm: 1000 }).type).toBe('22');
    // unbekannter Hersteller → Mittelwert
    expect(resolveCatalogSelection({ maker: 'xyz' }).maker).toBe(UNKNOWN_MAKER_ID);
    expect(catalogLabel(resolveCatalogSelection({}))).toBe('Typ 22 · 600 × 1000');
  });
});
