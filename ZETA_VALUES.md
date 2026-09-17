# Zeta-Werte (ζ) – Druckabfall in Armaturen und Verbindungen

## Überblick

**Zeta-Werte** (ζ) sind dimensionslose **lokale Widerstandsbeiwerte**, die zusätzliche Druckabfälle durch Rohrkrümmungen, Ventile, T-Stücke und andere Fittings berücksichtigen.

Die Druckabfall-Berechnung lautet:
$$\Delta p = \left(\lambda \cdot \frac{L}{D} + \zeta\right) \cdot \frac{\rho}{2} \cdot v^2$$

Wobei:
- **λ** = Darcy-Reibungsbeiwert (Rohrreibung)
- **L/D** = Rohrlängenverhältnis
- **ζ** = Zeta-Wert (lokale Verluste)
- **ρ** = Wasserdichte
- **v** = Strömungsgeschwindigkeit

---

## Zeta-Werte für Rohre (Pipes)

Typische Zeta-Werte für gängige Rohrkrümmungen:

| Fitting | Zeta | Anmerkung |
|---------|------|----------|
| Gerade (kein Fitting) | 0.0 | Baseline |
| 90° Bogen (R/D=1, sharp) | 0.9 | Scharfe Kurve |
| 90° Bogen (R/D=2, regular) | 0.5 | Normale Kurve |
| 90° Bogen (R/D=4, smooth) | 0.3 | Sanfte Kurve |
| 45° Bogen | 0.2 | Flacher Winkel |
| Kugelhahn (100% offen) | 0.05 | Minimale Verluste |
| Kugelhahn (50% offen) | 5.0 | Erhebliche Drosselung |
| Rückschlagventil | 2.0 | One-way flow resistance |
| Siebfilter | 10.0 | Hohe Verluste wenn verschmutzt |

---

## Zeta-Werte für Junctions (T-Stücke)

T-Stücke und Kreuzstücke haben unterschiedliche Zeta-Werte je nach Strömungsrichtung:

| Fitting | Durchgang | Abzweig | Anmerkung |
|---------|-----------|---------|----------|
| T-Stück | 0.4 | 1.0 | Standard 3-weg Junction |
| Kreuzstück | 0.6 | 1.2 | 4-weg Junction |

---

## Verwendung in HydrA-Sim

### Rohre (Pipes) anpassen

1. Wählen Sie ein **Rohr** im Editor
2. Im **Eigenschaften-Panel** rechts: Abschnitt **"Rohr"**
3. Feld **"Zeta-Wert (ζ)"**:
   - **Dropdown**: Wählen Sie eine gängige Armatur (90° Bogen, Ventil, etc.)
   - **Zahl rechts**: Aktueller Zeta-Wert wird angezeigt
   - Oder geben Sie einen **benutzerdefinierten Wert** ein

### Junctions (T-Stücke) anpassen

1. Wählen Sie ein **T-Stück** im Editor
2. Im **Eigenschaften-Panel** rechts: Abschnitt **"T-Stück / Junction"**
3. Feld **"Zeta-Wert (ζ)"**:
   - **Dropdown**: Wählen Sie T-Stück oder Kreuzstück
   - Wählen Sie **Durchgang** oder **Abzweig**
   - Oder geben Sie einen **benutzerdefinierten Wert** ein

---

## Auswirkungen auf die Simulation

- **Höhere Zeta-Werte** → **Höherer Druckabfall** → **Niedrigerer Volumenstrom**
- **Niedrigere Zeta-Werte** → **Niedrigerer Druckabfall** → **Höherer Volumenstrom**

Die **hydraulische Berechnung** berücksichtigt Zeta-Werte automatisch bei jedem Simulationsschritt.

---

## Tipps und Best Practices

### Rohre mit Fittings modellieren

**Option 1: Explizit mit Zeta-Wert**
- Erstellen Sie ein Rohr mit der physikalischen Länge
- Setzen Sie den Zeta-Wert für das Fitting (z.B. 0.9 für 90° Bogen)
- → Druckabfall = Rohrreibung + Fitting

**Option 2: Äquivalente Länge**
- Verwenden Sie die „äquivalente Rohrlänge" des Fittings statt Zeta
- Konvertieren: $\zeta = \lambda \cdot \frac{L_{äq}}{D}$
- Mit λ=0.03: Zeta=0.9 ≈ L_äq ≈ 30×D

### Unsicherheit berücksichtigen

Real-Netzwerke haben oft **Unsicherheiten** in:
- Rohrrauhheit
- Fitting-Typen
- Verschmutzungsgrad

**Tipp**: Verwenden Sie einen **Sicherheitsfaktor** (z.B. Zeta um 20% erhöhen) für realistische Vorhersagen.

---

## Weiterführend

- **EN 215**: Ventile für Heizungsanlagen – Zeta-Werte
- **ASHRAE Handbook**: Rohrkrümmungen und Verlust-Koeffizienten
- Herstellerangaben: Spezifische Zeta-Werte von Ventilen/Fittings beachten
