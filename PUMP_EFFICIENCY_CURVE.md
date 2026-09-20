# Pumpenkennlinie mit Leistungsbegrenzung

## Übersicht

Die Hocheffizienzkurve-Mode ermöglicht realistische Simulationen von modernen, effizienten Heizungspumpen. Im Gegensatz zur vereinfachten Konstantdruck-Mode berücksichtigt diese Funktion die physikalischen Grenzen der Pumpenkennlinie:

- **Bei niedrigem Durchfluss**: Maximal verfügbare Förderhöhe (z.B. 6 m)
- **Bei höherem Durchfluss**: Druck sinkt automatisch wegen Leistungsbegrenzung
- **Beispiel**: 40W Pumpe mit 6m Förderhöhe kann bei 1,5 m³/h nur noch ~2,7 m Höhe liefern

## Physikalischer Hintergrund

### Pumpenkennlinie
Die Kennlinie einer Zentrifugalpumpe folgt ungefähr einer quadratischen Kurve:

$$\Delta p = p_{max} \cdot \left(1 - \left(\frac{Q}{Q_{rated}}\right)^2\right)$$

wobei:
- $p_{max}$ = maximale Förderhöhe bei Durchfluss = 0 (z.B. 6 m ≈ 600 mBar)
- $Q_{rated}$ = Bemessungsdurchfluss bei Maximalleistung = $P_{max} / p_{max}$

### Leistungslimit
Die elektrische Leistung der Pumpe ist begrenzt. Die hydraulische Leistung berechnet sich als:

$$P_{hydraulisch} = \Delta p \cdot Q$$

Wenn $P_{hydraulisch} > P_{max}$, kann die Pumpe nicht mehr Druck liefern:

$$\Delta p \leq \frac{P_{max}}{Q}$$

### Effektive Kennlinie
Die tatsächlich verfügbare Förderhöhe ist das Minimum beider Constraints:

$$\Delta p_{effektiv} = \min\left(p_{max} \cdot \left(1 - \left(\frac{Q}{Q_{rated}}\right)^2\right), \frac{P_{max}}{Q}\right)$$

## Verwendung

### Einrichtung einer Hocheffizienzkurve-Pumpe

1. **Pumpe anlegen**: Ziehen Sie ein Pump-Symbol aus der Toolbar
2. **Betriebsart wählen**: Im Properties-Panel → Dropdown → "Hocheffizienzkurve"
3. **Parameter eingeben**:
   - **Max. Förderhöhe** (m): Maximale Druckhöhe bei Q=0
   - **Max. Leistung** (W): Maximale elektrische Leistung

### Typische Werte

#### Kleine Hocheffizienzkumpen (Heizung)
| Modell | Max. Leistung | Max. Förderhöhe | Bemessungs-Q | Bemerkung |
|--------|---------------|-----------------|--------------|-----------|
| Ultra-kompakt | 10 W | 2 m | 0,06 m³/h | Sehr kleine Systeme |
| Standard | 25 W | 4 m | 0,15 m³/h | Einfamilienhäuser |
| **Beispiel (Demo)** | **40 W** | **6 m** | **0,24 m³/h** | Typische Größe |
| Premium | 60 W | 8 m | 0,34 m³/h | Größere Anlagen |

## Mathematisches Lösungsverfahren

Das System wird iterativ gelöst mittels Fixpunkt-Iteration:

$$Q_{n+1} = \sqrt{\frac{\Delta p_{effektiv}(Q_n)}{R_{system}}}$$

Die Iteration konvergiert zum stabilen Betriebspunkt, wo:
- Pumpenkennlinie = Systemlastkurve
- $\Delta p_{effektiv}(Q^*) = R_{system} \cdot (Q^*)^2$

## Beispiel-Szenario

Datei: `examples/high_efficiency_pump.json`

**Anlage:**
- Hocheffizienzkumpe: 40W, 6m max. Förderhöhe
- Zwei Heizkörper à 500W (Wärmeleistung nominal)
- Rohrleitungen mit Durchmesser 10-12 mm

**Erwarteter Betriebspunkt:**
- Gesamtdurchfluss: ~0,2-0,3 m³/h
- Verfügbarer Druck: ~400-500 mBar (4-5 m Wassersäule)
- Leistungsaufnahme: ~25-40 W

## Diagramm-Interpretation

Das Pumpenkennlinie-Diagramm im Properties-Panel zeigt:

- **X-Achse**: Volumenstrom in m³/h
- **Y-Achse**: Verfügbare Förderhöhe in m
- **Orange Kurve**: Effektive Kennlinie (Minimum von Quadratisch + Leistungslimit)
- **Strichline**: Bemessungspunkt (Q_rated = P_max / p_max)

Besonderheiten:
- Bei Q < Q_rated: Kurve folgt primär der quadratischen Kennlinie
- Bei Q > Q_rated: Leistungslimit wirkt dominant (1/Q Abhängigkeit)
- Der Knick zeigt den Übergang zur Leistungslimit-dominierten Region

## Vergleich mit anderen Modi

| Modus | Charakteristik | Realismus | Rechenzeit |
|-------|----------------|-----------|-----------|
| Konstanter Druck | Druck unabhängig von Q | Niedrig | Sehr schnell |
| Konstanter Volumenstrom | Druck variabel (R·Q²) | Niedrig | Sehr schnell |
| **Hocheffizienzkurve** | **Reale Pumpenkennlinie** | **Hoch** | **Schnell** |

## Tipps für realistische Simulationen

1. **Richtige Pumpengröße**: Wählen Sie eine Pumpe, deren Bemessungspunkt (Q_rated) im gewünschten Betriebsbereich liegt
2. **System-Matching**: Bei konstantem Druck: Δp ≈ R_system · Q_design²
3. **Rohrdimensionierung**: Dickere Rohre → niedrigere Systemlast → niedrigere Pumpenleistung erforderlich
4. **Regelventile**: Thermostatventile reduzieren effektive Q, erhöhen Systemwiderstand
5. **Vergleich**: Simulieren Sie mit constant-pressure als Baseline, dann mit efficiency-curve für Realismus

## Normungen & Standards

- **EN 16297**: Energieeffizienz von Umwälzpumpen und Druckerhöhungspumpen
- **DIN EN 12105**: Hydraulische Charakteristiken von Pumpen
- **VO (EU) 2019/1781**: Ecodesign-Anforderungen für Elektromotoren und Pumpenaggregate

Diese Simulation vereinfacht die Realität durch:
- Annahme quasistatischer Bedingungen (keine dynamischen Effekte)
- Vernachlässigung von Wirkungsgradverlusten in den Netzwerk-Komponenten
- Vereinfachte Pumpenkennlinie (quadratisch statt gemessen)
