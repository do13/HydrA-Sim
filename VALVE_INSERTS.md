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

## Datenbank

| Typ | Voreinstellstufen | kV-Reihen | voll offen | Besonderheit |
|---|---|---|---|---|
| **AV9** | 1 … 9 | 1 K, 2 K | ≥ 4 K, Stufe 9: 1,200 m³/h | voll-offen-Reihe abgeleitet (siehe unten) |
| **Oventrop A** | – (eine Stufe) | 1 K, 1,5 K, 2 K | ≥ 4 K: 1,350 m³/h | **keine** Voreinstellung |
| **Danfoss RA-N** | 1 … 8 | 1 K, 2 K | ≥ 4 K, Stufe 8: 0,900 m³/h | voll-offen-Reihe abgeleitet |
| **Danfoss RA-DV** | 1 … 7, N (= 8) | 1 K, 2 K (React-Fühler, Datenblatt) | ≥ 4 K: voller Hub laut Datenblatt, N: 135 l/h | **Differenzdruckregler 50 mbar + kV 0,6 vor dem Regler** |
| **Heimeier V-exact II** | 1 … 8 (stufenlos) | 1 K, 2 K | ≥ 4 K: kvs, Stufe 8: 0,860 m³/h | seit 2012, Datenblatt 10/2023 |
| **Heimeier V-exakt** (alt) | 1 … 6 | 1 K, 2 K | ≥ 4 K: kvs, Stufe 6: 0,730 m³/h | bis 2012, Katalog 01/2010 |
| **Heimeier F-exakt** (alt) | 1 … 6 | 1 K, 2 K | ≥ 4 K: kvs, Stufe 6: 0,350 m³/h | Feinsteinstellung für kleine Volumenströme |
| **Heimeier Standard** | – (eine Stufe) | 1 / 1,5 / 2 / 2,5 / 3 K | ≥ 4 K: 1,350 m³/h | **keine** Voreinstellung |

Die Kennlinien des RA-DV stammen aus dem Danfoss-Datenblatt (siehe
„Dynamische Ventile“) und sind unabhängig vom RA-N.

## Datenbank: AV9

Voreinstellstufen 1 … 9. kV-Werte [m³/h] aus der Herstellerangabe:

| Voreinstellung | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 |
|---|---|---|---|---|---|---|---|---|---|
| **kV bei 1 K** Regelabweichung | 0,05 | 0,09 | 0,13 | 0,17 | 0,21 | 0,25 | 0,29 | 0,33 | 0,36 |
| **kV bei 2 K** Regelabweichung | 0,05 | 0,09 | 0,14 | 0,20 | 0,26 | 0,32 | 0,43 | 0,57 | 0,67 |
| **kV voll offen** (≥ 4 K) | 0,050 | 0,091 | 0,142 | 0,206 | 0,275 | 0,349 | 0,508 | 0,805 | **1,200** |

Die voll-offene Zeile ist nur für Voreinstellung 9 bekannt (1,2 m³/h); alle
anderen Werte sind abgeleitet (siehe unten).

## Datenbank: Oventrop A

| Regelabweichung | 1 K | 1,5 K | 2 K | ≥ 4 K (voll offen) |
|---|---|---|---|---|
| **kV** | 0,50 | 0,73 | 0,95 | 1,35 |

Das Ventil hat **keine** Voreinstellung: Der Einsatz hat genau eine Stufe
(`presetCount: 1`), die Auswahl der Voreinstellung ist damit wirkungslos und
liefert immer Stufe 1. Zwischen den Stützstellen wird wie bei allen Typen
linear interpoliert (z. B. 3 K ⇒ 1,15 m³/h).

## Datenbank: Danfoss RA-N und RA-DV

Voreinstellstufen 1 … 8. kV-Werte [m³/h] aus der Herstellerangabe:

| Voreinstellung | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 |
|---|---|---|---|---|---|---|---|---|
| **kV bei 1 K** Regelabweichung | 0,04 | 0,09 | 0,15 | 0,22 | 0,28 | 0,33 | 0,36 | 0,43 |
| **kV bei 2 K** Regelabweichung | 0,04 | 0,09 | 0,16 | 0,25 | 0,36 | 0,43 | 0,52 | 0,73 |
| **kV voll offen** (≥ 4 K) | 0,040 | 0,084 | 0,146 | 0,218 | 0,302 | 0,383 | 0,510 | **0,900** |

Die voll-offene Zeile ist nach demselben Reihenwiderstandsmodell wie beim AV9
abgeleitet (Anker: Voreinstellung 8, 0,900 m³/h).

## Datenbank: IMI Heimeier

Alle Werte sind Herstellerangaben mit Thermostat-Kopf (DN 10/15), „voll offen“ ist der
kvs-Wert. Keine Ableitung nötig – die Unterlagen nennen alle drei Zeilen.

**V-exact II** (seit 2012; Datenblatt 1210-01.483 DE ed. 8, 10/2023):

| Voreinstellung | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 |
|---|---|---|---|---|---|---|---|---|
| **kV bei 1 K** | 0,049 | 0,082 | 0,130 | 0,215 | 0,246 | 0,303 | 0,335 | 0,343 |
| **kV bei 2 K** | 0,049 | 0,090 | 0,150 | 0,265 | 0,330 | 0,470 | 0,590 | 0,670 |
| **kvs** (voll offen) | 0,049 | 0,102 | 0,185 | 0,313 | 0,420 | 0,565 | 0,740 | **0,860** |

**V-exakt** (Vorgänger, bis 2012; Katalog „Thermostat-Ventilunterteile“ 01/2010).
Der Katalog nennt je Stufe einen Bereich (xp 0,4 … 1,0 K bzw. 0,5 … 2,0 K); verwendet
wird jeweils der obere Wert bei 1 K bzw. 2 K:

| Voreinstellung | 1 | 2 | 3 | 4 | 5 | 6 |
|---|---|---|---|---|---|---|
| **kV bei 1 K** | 0,038 | 0,076 | 0,126 | 0,180 | 0,234 | 0,262 |
| **kV bei 2 K** | 0,047 | 0,098 | 0,161 | 0,234 | 0,364 | 0,468 |
| **kvs** (voll offen) | 0,054 | 0,104 | 0,174 | 0,247 | 0,459 | **0,730** |

**F-exakt** (Feinsteinstellung, Katalog 01/2010):

| Voreinstellung | 1 | 2 | 3 | 4 | 5 | 6 |
|---|---|---|---|---|---|---|
| **kV bei 1 K** | 0,016 | 0,038 | 0,057 | 0,095 | 0,141 | 0,215 |
| **kV bei 2 K** | 0,017 | 0,041 | 0,063 | 0,111 | 0,177 | 0,316 |
| **kvs** (voll offen) | 0,017 | 0,041 | 0,063 | 0,114 | 0,187 | **0,350** |

**Standard** ohne Voreinstellung (DN 15, Katalog 01/2010): kV 0,25 / 0,37 / 0,49 /
0,58 / 0,66 bei 1 / 1,5 / 2 / 2,5 / 3 K, kvs 1,35 (DN 10: 1,25). Standard-flachdichtend
und „umgekehrte Flussrichtung“ haben dieselben Daten.

Erkennen am Ventil: Ring **1–6** mit Raststufen → V-exakt (bzw. F-exakt bei
Feinsteinstellung), **1–8** stufenlos → V-exact II, keine Zahlen → Standard.

## Dynamische Ventile (Differenzdruckregler)

Der **RA-DV** („Dynamic Valve“) ist ein voreinstellbares Ventil mit
eingebautem Differenzdruckregler.

**Quelle:** Danfoss Datenblatt „Dynamic Valve™ RA-DV“ (AI125086402935de,
Ausgabe 01/2026). Min./max. Differenzdruck am Ventil **0,1 / 0,6 bar**;
maximaler Durchfluss je Voreinstellung bei 0,1 bar:

| Voreinstellung | 1 | 2 | 3 | 4 | 5 | 6 | 7 | N |
|---|---|---|---|---|---|---|---|---|
| voller Hub (TWA) → „voll offen“ | 10 | 15 | 20 | 35 | 50 | 80 | 100 | 135 l/h |
| React, Xp 1 K → Kurve 1 K | 10 | 14 | 19 | 31 | 40 | 50 | 57 | 65 l/h |
| React, Xp 2 K → Kurve 2 K | 10 | 15 | 20 | 35 | 49 | 74 | 85 | 110 l/h |

**Modell:** Der Regler hält **50 mbar = 5 000 Pa** über dem Ventileinsatz;
davor liegt ein Element mit **kV 0,6** (Druckverlust des Reglers). Zusammen
braucht das Ventil bei N und 135 l/h
50 mbar + (0,135/0,6)² bar ≈ **100 mbar** – genau den Mindestdifferenzdruck
des Datenblatts. Die kV-Werte des Einsatzes werden im Code exakt aus den
Durchflüssen gerechnet: $k_{V,Einsatz} = \dot V / \sqrt{0{,}05\ \text{bar}}$;
der Regler gibt damit je Voreinstellung genau den Datenblattwert frei.

### Was bedeutet der kV-Wert vor dem Regler?

Er beschreibt **nicht** eine zusätzliche Drossel im Wasserweg, sondern den
**volumenstromabhängigen Druckverlust des Reglers selbst** (über den
Ausgangsdruck hinaus): Der Regler braucht auf seiner Vorderseite umso mehr
Druck, je mehr Wasser er durchlassen soll –

$$\Delta p_{vor}(\dot V) = \Big(\frac{\dot V}{k_{V,vor}}\Big)^2 \cdot 1\,\text{bar}$$

Damit braucht das Ventil einen Mindest-**Vordruck**, der mit dem Volumenstrom
quadratisch wächst:

$$\Delta p_{nötig} = \Delta p_{reg} + \Delta p_{vor}(\dot V)$$

*(API: `valveUpstreamLossPa()`, `valveRequiredUpstreamPressurePa()`; im Panel
steht der Bedarf als mbar neben dem verfügbaren Druck.)*

Der Fließweg ist dabei: **[Element kV 0,6] → [Regler] → [Ventileinsatz]**, und
der Regler hält seine 50 mbar **über dem Einsatz** – nicht über dem ganzen
Ventil.

### Durchfluss

Der Regler lässt höchstens

$$\dot V_{reg} = k_{V,Einsatz}(\text{Stufe}, \Delta T) \cdot \sqrt{\Delta p_{reg} / 1\,\text{bar}}
= k_{V,Einsatz} \cdot 0{,}2236 \qquad (\Delta p_{reg} = 50\ \text{mbar})$$

durch – unabhängig vom Druck im Netz. Der tatsächliche Durchfluss ist der
kleinere von zwei Werten:

$$\dot V = \min\Big( k_{V,eff} \cdot \sqrt{\Delta p_{verfügbar}/1\,\text{bar}},\ \dot V_{reg} \Big)$$

mit $k_{V,eff}$ = Reihenschaltung aus Ventileinsatz und dem 0,6-Element
($1/k_V^2$ addiert sich).

### Beide Schreibweisen sind identisch

Die Begrenzung ist gleichbedeutend mit der Vordruck-Anforderung: Verlangt der
Regler $\Delta p_{nötig} = \Delta p_{reg} + \Delta p_{vor}(\dot V)$, so erhält
man mit $\Delta p_{verfügbar} = \Delta p_{nötig}$ genau

$$k_{V,Einsatz} \cdot \sqrt{\frac{\Delta p_{verfügbar} - \Delta p_{vor}}{1\,\text{bar}}}
= k_{V,Einsatz} \cdot \sqrt{\frac{\Delta p_{reg}}{1\,\text{bar}}} = \dot V_{reg}$$

und die Reihenschaltung liefert dabei denselben Wert:

$$\frac{1}{k_{V,eff}^2} = \frac{1}{k_{V,Einsatz}^2} + \frac{1}{k_{V,vor}^2}
\;\Longrightarrow\;
k_{V,eff}\sqrt{\frac{\Delta p_{nötig}}{1\,\text{bar}}} = \dot V_{reg}$$

**Beispiel** (N, 2 K, $k_{V,Einsatz} = 0{,}492$ ⇔ 110 l/h, $k_{V,vor} = 0{,}6$):
$\dot V_{reg} = 0{,}110$ m³/h;

| verfügbarer Druck | Durchfluss | Regler |
|---|---|---|
| 200 mbar | 0,110 m³/h | hält 50 mbar, baut 116 mbar ab |
| **84 mbar** | 0,110 m³/h | Grenze: 50 mbar + 34 mbar Verlust vor dem Regler |
| 50 mbar | 0,085 m³/h | offen – der Regler bekommt seine 50 mbar nicht mehr zusammen |
| 20 mbar | 0,054 m³/h | offen, reine Reihenschaltung |

Netze, die knapp ausgelegt sind, „schalten" das Ventil damit praktisch ab – der
Vordruck-Bedarf ist deshalb im Panel sichtbar.

**Umsetzung im Solver** (`src/engine/hydraulics.ts`):

1. Der Ventilwiderstand im Baum ist der der **Reihenschaltung**
   (`valveKvsAt()` liefert den wirksamen kV-Wert, also Einsatz + Element vor
   dem Regler; bei voll geöffnetem Ventil analog `valveFullOpenKvs()`). Genau
   dieser Widerstand gilt, wenn der Regler nicht regeln kann.
2. In `distributeNode()` wird der Volumenstrom zusätzlich **hart auf
   $\dot V_{reg}$ begrenzt**. Damit ist die Massenbilanz immer erfüllt – auch
   wenn die Druckverteilung noch nicht angepasst ist.
3. Die abgeschnittene Menge würde aber weiterhin den Druckverlust ihres
   *freien* Volumenstroms „erwarten“. Deshalb wiederholt `solveHydraulics()` die
   Lösung (max. 12 Durchgänge) und ersetzt jeden greifenden Reglerzweig durch
   einen Widerstand $R = \Delta p_{verfügbar} / \dot V_{reg}^2$. Das entspricht
   einem Netz, in dem der Zweig genau die Reglermenge zieht und der
   überschüssige Druck **im Regler** abgebaut wird. Abbruch, sobald sich die
   Widerstände relativ um weniger als $10^{-9}$ ändern.

Nur wenn das Netz überhaupt ein Ventil mit `regulatedDpPa` enthält, wird
iteriert – alle anderen Netze (und damit alle bisherigen Ergebnisse,
Regressions-Orakel) werden unverändert in **einem** Durchgang gelöst.

**Auslegung.** Bei einem geregelten Ventil ist nicht der kV-Wert des Einsatzes
maßgebend, sondern der **freigegebene Volumenstrom**: Der Einsatz sieht immer
nur den Regeldruck. `designValvePreset()` vergleicht deshalb in
Volumenströmen (`valveDesignFlowM3h()`, Parameter `availablePressurePa`) und
wählt die kleinste Stufe mit $\dot V_{reg} \ge \dot V_{req}$ – bei zu kleinem
Vordruck fällt der Vergleich automatisch auf die Reihenschaltung zurück.

**Anzeige:** Im Heizkörper-Panel steht bei geregelten Ventilen zusätzlich
„Differenzdruckregler 50 mbar: Durchfluss auf max. x,xxx m³/h begrenzt
(druckunabhängig)“ sowie der **Vordruck-Bedarf** bei diesem Volumenstrom
(„50 mbar Regeldruck + y mbar Verlust vor dem Regler“) mit Vergleich zum
tatsächlich verfügbaren Druck (✓ bzw. „reicht nicht, der Regler kann nicht
regeln“). In der Voreinstellungsliste erscheint hinter jeder Stufe der
freigegebene Volumenstrom.

**Rechenzeit:** Netze mit geregelten Ventilen brauchen wegen der Iteration
mehrere Lösungsdurchgänge je Zeitschritt (Abbruch, sobald sich die Widerstände
nicht mehr ändern; Obergrenze 12). Für die Auslegung (`designValvePresets()`
iteriert zusätzlich über die Voreinstellungen) und für Simulationen mit solchen
Netzen ist das spürbar, aber unkritisch: eine 6-h-Simulation mit geregeltem
Ventil läuft in derselben Größenordnung wie ohne (Test in
`valveTypes.test.ts`).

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
Reihen (z. B. 1 K, 2 K – beim Oventrop A zusätzlich 1,5 K) und „voll offen“ bei
≈ 4 K. Dazwischen wird **linear im kV-Wert** interpoliert, oberhalb 4 K bleibt
der Wert konstant, bei $\Delta T \le 0$ ist das Ventil geschlossen (kV = 0).
Damit sind auch andere Regelabweichungen (z. B. 1,5 K oder 2,5 K) rechenbar.
Eine Interpolation im Widerstandsraum wurde verworfen: die Herstellerdaten
folgen über den Bereich 1–4 K besser $k_V \propto \Delta T^{0{,}9}$, was der
linearen kV-Interpolation entspricht.

`valveKvsAt()` liefert den **wirksamen** kV-Wert des Ventils, also einschließlich
der in Reihe liegenden Elemente (`seriesKvs`, z. B. 0,6 beim RA-DV). Nur bei
Typen ohne `seriesKvs` ist das der kV-Wert des Einsatzes selbst – die
Reglergrenze hängt dagegen immer am Einsatz (`valveRegulatedFlowM3h()`).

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
   größte gewählt). Bei Ventilen mit **Differenzdruckregler** wird stattdessen
   der freigegebene Volumenstrom verglichen (siehe oben).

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

- **Ventileinsatz**: `— Altdaten (konstanter kV) —` oder ein Typ aus der Datenbank (AV9, Danfoss RA-N, Oventrop A, Danfoss RA-DV)
- **Voreinstellung**: die Stufen des Einsatzes mit dem jeweiligen kV-Wert bei der
  Auslegungs-Regeldifferenz (bei geregelten Ventilen zusätzlich der freigegebene
  Volumenstrom); der Oventrop A hat nur die Stufe 1
- Kennlinienwerte (1 K / 2 K / voll offen, ggf. weitere Stützstellen), aktueller
  Betriebspunkt (ΔT → kV, Öffnung in %) und das **kV-ΔT-Diagramm** mit Markierung
  der Auslegungs-Regeldifferenz und des aktuellen Betriebspunkts; bei geregelten
  Ventilen zusätzlich Durchflussgrenze, Vordruck-Bedarf und der Vergleich mit dem
  verfügbaren Druck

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
| `src/__tests__/heimeier.test.ts` | Heimeier V-exact II, V-exakt, F-exakt (alle Tabellenwerte, Monotonie), Standard, Auslegung |
| `src/__tests__/valveTypes.test.ts` | Oventrop A (eine Stufe), RA-N (Tabellenwerte, abgeleitete voll-offen-Reihe), RA-DV (Datenblattwerte je Voreinstellung, 0,1 bar Mindestdruck, kV 0,6 vor dem Regler, Vordruck-Bedarf, Reglergrenze, Auslegung) sowie die Engine: Begrenzung des Durchflusses, Druckunabhängigkeit, Massenbilanz und Druckverschiebung zum Nachbarzweig, Gleichgewichtstemperatur und eine Simulation mit geregeltem Ventil |
