# Abtauung des Wärmeerzeugers – Dokumentation

## Überblick

Luft-Wasser-Wärmepumpen müssen ihren Verdampfer regelmäßig abtauen. Während
eines Abtauvorgangs gibt der Erzeuger **keine** Wärme an das Heizungswasser ab –
im Gegenteil: er **entzieht** dem Umlaufwasser Wärme (der Vorlauf wird kälter als
der Rücklauf). Die Umwälzpumpe läuft dabei weiter, in der Entzugsphase mit
erhöhtem Sollwert.

Die Abtauung ist pro **Wärmeerzeuger** konfigurierbar (Eigenschaften-Panel →
Abschnitt **„Abtauung"**) und wird optional durch einen **Mindestvolumenstrom**
abgesichert (Abschnitt **„Betriebsgrenzen"**).

---

## Ablauf eines Abtauvorgangs

| Phase | Dauer-Feld | Leistung des Erzeugers | Umwälzpumpe |
|---|---|---|---|
| Pause vorher | `pauseBefore` (s) | 0 W | läuft (Sollwert unverändert) |
| Entzug | `extractDuration` (s) | `−extractPowerW` | läuft, Sollwert **+`pumpBoostPercent` %** |
| Pause nachher | `pauseAfter` (s) | 0 W | läuft (Sollwert unverändert) |

* Startzeitpunkt: `startTime` (Simulationssekunden seit Beginn, in der UI als Uhrzeit `hh:mm`).
* Während des Entzugs gilt für die Vorlauftemperatur weiterhin
  $\Delta T = P / (\dot m \cdot c_p)$ – mit **negativem** $P$ wird der Vorlauf
  also kälter als der Rücklauf (VL < RL).
* Der Pumpen-Boost erhöht den Sollwert der Erzeugerpumpe:
  * Konstantdruck / Proportionaldruck → Druck-Sollwert × (1 + Boost)
  * Volumenstrom-Vorgaben (konstant / proportional / Sekundärkreis) → Volumenstrom × (1 + Boost)
  * Ist die **Pumpenkurve als Envelope** aktiv, begrenzt sie den Boost physikalisch
    (das kann eine reale Pumpe nicht überschreiten).
* Der Abtauvorgang hat **Vorrang** vor Sperrzeiten und vor der Regelung
  (variable/Ein-Aus/konstant).

Nicht überlappende Vorgänge sind empfehlenswert; bei Überlappung gewinnt der
zeitlich erste passende Vorgang.

---

## Mindestvolumenstrom (Betriebsgrenze)

Fällt der tatsächliche Durchfluss des Erzeugers unter `minFlowM3h`, geht die
Leistung auf 0. Das verhindert den unphysikalischen Temperaturhub
$\Delta T = P/(\dot m \, c_p) \to \infty$ für $\dot m \to 0$ – dieser Fall tritt
z. B. ein, wenn alle Thermostatventile geschlossen sind (Räume warm).

* Ohne Leistung ist der Erzeuger-Vorlauf exakt gleich dem Erzeuger-Rücklauf.
* `minFlowM3h = 0` schaltet die Grenze ab (Altzustand).
* Bei entkoppelten Kreisen (Parallelpuffer) wird der **Primärvolumenstrom**,
  sonst der **Kreisvolumenstrom** geprüft.

---

## Auswertung

* **Erzeuger-Diagramm**: hellblaue Flächen = Abtau-Pausen, kräftig blaue Fläche = Entzug
  (beide mit ❄ markiert), graue Flächen = Sperrzeiten. Der Vorlauf (rot) liegt
  während des Entzugs **unter** dem Rücklauf (blau).
* **Energiebericht**: Zeile „→ Abtau-Entzug (aus dem Umlaufwasser)" zeigt die
  entzogene Energie; sie ist in der Erzeugerwärme netto enthalten, wodurch die
  Wasserbilanz geschlossen bleibt.
* **Datenpunkte**: `SimDataPoint.buffer.defrostActive`, `.defrostPhase`
  (`pause-before` | `extract` | `pause-after`), `EnergyBalance.defrostExtractWh`.

---

## Beispiel

`examples/defrost_cycle.json` – Reihenpuffer-Netz mit zwei Abtauvorgängen
(00:30 und 01:15, je 120 s Pause → 600 s Entzug mit 3000 W → 120 s Pause,
Pumpen-Boost 20 %, Mindestvolumenstrom 0,05 m³/h).

---

## Umsetzung im Code

| Ort | Inhalt |
|---|---|
| `src/types/index.ts` | `DefrostEvent`, `HeatGeneratorData.minFlowM3h`, `HeatGeneratorData.defrostEvents`, `createDefrostEvent()` |
| `src/engine/bufferStorage.ts` | `getDefrostState()` (Phasen, Leistung, Boost), `DefrostPhase`, `NO_DEFROST` |
| `src/engine/hydraulics.ts` | `options.generatorPumpBoostPercent`, Boost in `solvePrimaryCircuit()` |
| `src/engine/simulation.ts` | Vorgabe am Schrittanfang (kein Euler-Lag), Mindestvolumenstrom-Prüfung nach der Hydraulik (Schritt 3b), Snapshot-Felder, Bilanz `defrostExtractWh` |
| `src/components/PropertiesPanel.tsx` | Abschnitte „Betriebsgrenzen" und „Abtauung" (`DefrostTable`) |
| `src/components/Charts.tsx` | `defrostPauseAreas` / `defrostExtractAreas` im Erzeuger-Diagramm |
| `src/__tests__/defrost.test.ts` | Phasenlogik, Mindestvolumenstrom, Abtauung im Simulationslauf, Bilanz |
