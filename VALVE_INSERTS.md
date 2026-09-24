# Ventileinsätze und Ventilvoreinstellung

## Übersicht

Ein Thermostatventil besteht aus zwei Bauteilen:

- **Ventileinsatz** (Typ + **Voreinstellung**): begrenzt den Durchfluss dauerhaft (hydraulischer Abgleich).
- **Thermostatkopf**: öffnet und schließt den Ventilspalt in Abhängigkeit von der **Regelabweichung**
  $\Delta T = T_{Soll} - T_{Raum}$ (positiv = Raum zu kalt ⇒ Ventil öffnet).

Der wirksame $k_V$-Wert ist damit **kein einzelner, konstanter Wert**, sondern
ergibt sich immer aus Voreinstellung **und** Öffnung:

$$k_{V,eff} = k_V(\text{Typ},\ \text{Voreinstellung},\ \Delta T)$$

Der frühere Proportionalbereich (`proportionalBand`) entfällt für Heizkörper mit
Ventileinsatz. Die bleibende Regelabweichung im stationären Betrieb ist kein
Eingabewert mehr, sondern stellt sich aus Kennlinie, Auslegung und Volumenstrom ein.

Betroffene Dateien:

| Datei | Inhalt |
|---|---|
| `src/utils/valveInserts.ts` | Datenbank, Interpolation, Auswahl der Voreinstellung |
| `src/engine/hydraulics.ts` | `radiatorValveKv()`, `radiatorValveOpening()` (wirksamer kV / Öffnungsgrad) |
| `src/engine/valveDesign.ts` | Zielauslegung (`designValvePresets()`) |
| `src/engine/simulation.ts` | Ventilöffnung je Zeitschritt aus der Kennlinie |

## Datenbank: AV9

Voreinstellstufen 1 … 9. kV-Werte [m³/h] aus der Herstellerangabe:

| Voreinstellung | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 |
|---|---|---|---|---|---|---|---|---|---|
| **kV bei 1 K** Regelabweichung | 0,05 | 0,09 | 0,13 | 0,17 | 0,21 | 0,25 | 0,29 | 0,33 | 0,36 |
| **kV bei 2 K** Regelabweichung | 0,05 | 0,09 | 0,14 | 0,20 | 0,26 | 0,32 | 0,43 | 0,57 | 0,67 |
| **kV voll offen** (≥ 4 K) | 0,050 | 0,091 | 0,142 | 0,206 | 0,275 | 0,349 | 0,508 | 0,805 | **1,200** |

Die voll-offene Zeile ist nur für Voreinstellung 9 bekannt (1,2 m³/h); alle
anderen Werte sind abgeleitet (siehe unten).

## Ableitung der unbekannten voll-offen-Werte

Eine konstante Faktorfortschreibung („gleiches Verhältnis voll offen / 2 K für
alle Voreinstellungen“) ist **falsch**: in Herstellerdiagrammen laufen die
Kurven „1 K“, „2 K“ und „max.“ bei **kleinen** Voreinstellungen zusammen und
fächern erst zu großen Voreinstellungen hin auf. Bei kleinen Voreinstellungen
begrenzt die Voreinstellbohrung den Durchfluss – ein weiterer Hub bringt kaum
noch kV-Gewinn.

Modell: Voreinstellung und Thermostatspalt liegen hydraulisch **in Reihe**, ihre
Widerstände $\propto 1/k_V^2$ addieren sich. Der Widerstandsbeitrag des
Thermostatteils ist eine Eigenschaft des Ventiloberteils und damit
**unabhängig von der Voreinstellung**. Mit einem einzigen bekannten
voll-offen-Wert (Anker, hier Voreinstellung 9) folgt deshalb für jede Stufe $p$:

$$\frac{1}{k_{V,offen}(p)^2} = \frac{1}{k_{V,2\,K}(p)^2} + \Delta R,
\qquad
\Delta R = \frac{1}{k_{V,offen}(9)^2} - \frac{1}{k_{V,2\,K}(9)^2} = 0{,}6944 - 2{,}2277 = -1{,}5332$$

Anschaulich: bei kleinen Voreinstellungen dominiert der (große) Widerstand der
Voreinstellbohrung, der Differenzterm fällt kaum ins Gewicht ⇒ die Kurven
bleiben zusammen. Bei großen Voreinstellungen ist der Presetwiderstand klein,
der Differenzterm wirkt voll ⇒ die Kurven fächern auf.

**Gegenprobe (Modellprüfung an den Herstellerdaten):** Wendet man denselben
Ansatz von der 2-K- auf die 1-K-Reihe an
($\Delta R_{1K} = 1/0{,}36^2 - 1/0{,}67^2 = 5{,}488$), ergeben sich die
tabellierten 1-K-Werte mit maximal ≈ 6 % Abweichung (z. B. Voreinstellung 4:
Modell 0,181 m³/h statt 0,17 m³/h). Das bestätigt die Annahme eines
voreinstellungsunabhängigen Differenzwiderstands. Ist zu einem Einsatz **kein**
voll-offen-Wert bekannt, dient die Bezugsreihe selbst als Obergrenze.

## Interpolation zwischen den Regelabweichungen

Stützstellen je Voreinstellung: 0 K → 0 (Ventil geschlossen), die tabellierten
Reihen (hier 1 K, 2 K) und „voll offen“ bei ≈ 4 K. Dazwischen wird **linear im
kV-Wert** interpoliert, oberhalb 4 K bleibt der Wert konstant, bei $\Delta T \le 0$
ist das Ventil geschlossen (kV = 0). Damit sind auch andere Regelabweichungen
(z. B. 1,5 K oder 2,5 K) rechenbar. Eine Interpolation im Widerstandsraum wurde
verworfen: die Herstellerdaten folgen über den Bereich 1–4 K besser
$k_V \propto \Delta T^{0{,}9}$, was der linearen kV-Interpolation entspricht.

## Zeitverhalten (Stellgliedträgheit)

Die Kennlinie wird an der vom Thermostatfühlkörper **wahrgenommenen**
Raumtemperatur ausgewertet, nicht am Ist-Wert: Tiefpass erster Ordnung mit der
Zeitkonstante „Stellgliedträgheit" (`GlobalParams.valveActuatorTime`, Standard
600 s). Ein träger Kopf hält das Ventil länger offen und lässt den Raum stärker
überschwingen. Die Engine erhält diese Temperatur über
`solveHydraulics({ thermostatTemps })`; der angezeigte Öffnungsgrad nutzt
dieselbe Basis (Test: `valveInserts.test.ts` → „reagiert auf die gefühlte
(träge) Raumtemperatur").

## Gleichgewichtstemperatur

Die angezeigte Gleichgewichtstemperatur („T_Gleichgew." im Hydraulikbericht, „T∞"
am Heizkörperknoten) ist die Raumtemperatur, bei der die Wärmeabgabe den
Wärmeverlust des Raums deckt. Sie wird **nicht** aus dem gerade gemessenen
Volumenstrom berechnet, sondern über eine Wärmeleistungs-Funktion
$Q(T_{Raum})$, die bei jedem Kandidaten für $T_{Raum}$ die dann gültige
Ventilstellung einsetzt (`radiatorHeatAtRoomTemp()`): kühlt der Raum ab, öffnet
das Thermostat und der Volumenstrom steigt.

Folge: Die Größe ist unabhängig vom aktuellen Betriebspunkt. Auch wenn das
Ventil statisch gerade geschlossen ist (Raum genau auf Sollwert ⇒ 0 W), ergibt
sich die Temperatur, auf die sich der Raum einpendeln würde – vorher lieferte
diese Konstellation fälschlich die Außentemperatur. Für Heizkörper ohne
Ventileinsatz gilt entsprechend der lineare Hub aus dem Proportionalbereich.

## Auslegung der Voreinstellung (Zielauslegung)

`designValvePresets()` in `src/engine/valveDesign.ts` legt für jeden Heizkörper
Ventileinsatz und Voreinstellung aus:

1. **Wärmebedarf** $Q_{req} = \dot U \cdot (T_{Raum} - T_{aussen})$ – Raumtemperatur ist die **Starttemperatur** des Raums (`roomStartTemp`), dieselbe Bezugsgröße wie im statischen Abgleich (siehe `PLANUNG.md` 3.4)
2. **Auslegungsvolumenstrom**: Volumenstrom, der $Q_{req}$ bei der
   **Auslegungs-Raumtemperatur** $T_{Soll} - \Delta T_{Auslegung}$ liefert
   (Bisektion über die EN-442-Kennlinie, inkl. Heizflächenexponent $n$)
3. **Erforderlicher kV-Wert** bei der Auslegungs-Regeldifferenz:
   $k_{V,req} = \dot V_{req} / \sqrt{\Delta p_{verfügbar}/1\,\text{bar}}$
4. **Begrenzung** durch die Auslegungsgrenzen aus dem Werkzeugkasten:
   max. Δp der Heizfläche (untere Grenze), max. Volumenstrom und min. Spreizung (obere Grenze)
5. **Voreinstellung**: kleinste Stufe, deren kV-Wert bei der
   Auslegungs-Regeldifferenz $k_{V,req}$ erreicht (reicht keine Stufe, wird die
   größte gewählt)

Die **Auslegungs-Regeldifferenz** ist frei wählbar (`kvsDesignDeviationK`,
Standard 2 K, Werkzeugkasten → „Ventilauslegung“). Sie entspricht der bleibenden
Regelabweichung: Eine Auslegung auf 2 K bedeutet, dass der Raum im
Auslegungsfall etwa 2 K unter dem Sollwert bleibt – das Ventil braucht eine
positive Abweichung, um überhaupt Durchfluss durchzulassen. Eine kleinere
Auslegungs-Regeldifferenz erfordert eine **größere** Voreinstellung (bei
kleinerem ΔT ist der Ventilspalt enger).

**Fixpunkt-Iteration:** Der verfügbare Differenzdruck am Heizkörper hängt selbst
davon ab, wie weit die Ventile gedrosselt sind. Die Auslegung startet deshalb
mit vollständig geöffneten Ventilen und wird wiederholt, bis sich die
Voreinstellungen nicht mehr ändern (`converged: true`). Ohne diese Iteration
verschiebt jeder Klick auf „auslegen“ das Ergebnis weiter.

## Altdaten ohne Ventileinsatz

Heizkörper ohne `valveType` rechnen weiter wie bisher (konstanter `kVs` ×
linearer Hub aus `proportionalBand`, Ersatzwert 2 K). Das ist bewusst so:
gespeicherte Netze, Share-Links und die Beispieldateien behalten ihre Zahlen
(Regressions-Orakel `legacy-baseline.json` unverändert). Ein Klick auf
„⚙ Voreinstellungen auslegen“ weist allen Heizkörpern einen Ventileinsatz zu und
stellt sie auf die Kennlinie um; alternativ lässt sich der Einsatz im
Heizkörper-Panel einzeln wählen.

## Bedienung

**Heizkörper-Panel → Abschnitt „Thermostatventil“**

- **Ventileinsatz**: `— Altdaten (konstanter kV) —` oder ein Typ aus der Datenbank (AV9)
- **Voreinstellung**: 1 … 9 mit dem jeweiligen kV-Wert bei der Auslegungs-Regeldifferenz
- Kennlinienwerte (1 K / 2 K / voll offen), aktueller Betriebspunkt
  (ΔT → kV, Öffnung in %) und das **kV-ΔT-Diagramm** mit Markierung der
  Auslegungs-Regeldifferenz und des aktuellen Betriebspunkts

**Werkzeugkasten → Abschnitt „Ventilauslegung“**

- **Auslegungs-Regeldifferenz** [K]
- Grenzen: max. Δp Heizfläche, max. Volumenstrom, min. Spreizung
- **⚙ Voreinstellungen auslegen** – Zielauslegung für alle Heizkörper

**Anzeige:** Der Hydraulikbericht zeigt je Heizkörper `Typ / Voreinstellung` und
den wirksamen kV-Wert; der Heizkörperknoten zeigt z. B. `AV9 / 5`. Der
Öffnungsgrad (0–100 %) in Knoten, Diagrammen und CSV ist der auf den
voll-offen-kV-Wert der eingestellten Voreinstellung bezogene Wert.

## Beispielprojekt

`examples/valve_inserts.json` – zwei unterschiedlich große Heizflächen
(3000 W / 100 W/K und 1500 W / 50 W/K) an einem Verteiler, ausgelegt für 2 K
Regelabweichung (AV9/8 und AV9/5). Beide Räume stellen sich trotz
unterschiedlicher Last auf etwa dieselbe Temperatur ein – der Effekt des
hydraulischen Abgleichs über die Voreinstellung. Der Test prüft, dass die im
Beispiel gespeicherten Voreinstellungen dem Auslegungsergebnis entsprechen.

## Tests

| Datei | Inhalt |
|---|---|
| `src/__tests__/valveInserts.test.ts` | Datenbank, Tabellenwerte, Interpolation, abgeleitete voll-offen-Reihe, Modell-Gegenprobe, Auswahl der Stufe; Hydraulik (kV-Kennlinie ⇒ Volumenstrom) und Simulation (bleibende Regelabweichung, Schließen oberhalb des Sollwerts) |
| `src/__tests__/valveDesign.test.ts` | Zielauslegung: kleinste ausreichende Stufe, Abhängigkeit von der Auslegungs-Regeldifferenz, Fixpunkt-Stabilität, Hydraulikfehler, Zusammenspiel mit der Simulation (beide Räume nahe der Zieltemperatur) |
