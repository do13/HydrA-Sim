# Plan: Phase 15 – VL/RL-Topologie (Rollen statt Adapterknoten)

> Status: **abgestimmt** (2026-09-20)
> Ziel: Wärmeerzeuger und Pufferspeicher hydraulisch korrekt verdrahtbar machen – inklusive
> funktionierendem Reihenpuffer (2-Anschluss) – ohne den Heizkreis 2-adrig zeichnen zu müssen.

---

## Stand (2026-09-20)

| Schritt | Inhalt | Status |
|---|---|---|
| 1 | `src/engine/topology.ts` – Anschlüsse, Rollen, Ketten, Warnungen | ✅ fertig |
| 2 | `src/engine/hydraulics.ts` – `pipeR(rail)`, `R_System = VL + Baum + RL` | ✅ fertig |
| 3 | Thermik: Generatorhub mit Kreislaufvolumenstrom, RL-Kette wirksam machen | ✅ fertig |
| 4 | Validierungswarnungen im UI (Banner) | ⬜ offen |
| 5 | UI: Kantenfarben VL/RL, Label-Temperaturen, Panel-Hinweise | ✅ fertig (Banner fehlt → Schritt 4) |
| 6 | Beispiele + Doku | ✅ fertig (`parallel_buffer.json`, `series_buffer.json`) |

**Neu/geändert in Schritt 1+2**

* `src/engine/topology.ts` (neu): Anschlusstabelle (`terminalsOf`, `portPairsOf`),
  `classifyEdges()` (Rolle je Kante), `discoverTopology()` (Fahrer, Einspeisekante,
  Kunden-Baum, VL-Kette, RL-Kette, RL-Senke, Anker) und Warnungen
  (`rail-conflict`, `series-buffer-in-supply-line`, `return-edge-in-supply-path`,
  `rl-chain-branched`, `generator-cold-in-unconnected`).
* `src/types/index.ts`: `PipeRail` + optionaler Override `PipeData.rail`.
* `src/engine/hydraulics.ts`: `pipeR(data, rail)` / `pipeCapWh(data, rail)`,
  `buildSubtree()` nutzt `treeEdgeIds` der Topologie (Buffer-Hack und
  Primärkreis-Filter entfallen), `R_system = R_VL-Kette + R_Baum + R_RL-Kette`,
  `HydraulicResult.railByEdge` / `.topology` für die Thermik.
* Tests: `src/__tests__/topology.test.ts` (18), `src/__tests__/regression-baseline.test.ts`
  + `src/__tests__/fixtures/legacy-baseline.json` (Zahlen aller `examples/*.json` und des
  App-Startnetzes eingefroren), Phase-15-Fälle in `src/__tests__/hydraulics.test.ts`.

**Bewusste Verhaltensänderung (nur bei explizit verdrahteten Geräten)**: Eine Leitung
zwischen zwei Geräteanschlüssen (z. B. `buf.sec-top → Pumpe` oder `gen.hot-out → Pumpe`)
zählt jetzt **einmal** mit ihrer echten Länge in den Kreislaufwiderstand; vorher war sie
„nur Optik“ (Pumpe) bzw. wurde gar nicht gerechnet. Die Volumenströme solcher Netze sind
deshalb minimal kleiner. Alle `both`-Kanten (klassische Einlinien-Netze) bleiben
zahlenmäßig **unverändert** – durch das Regressions-Orakel abgesichert.

### Schritt 3 – Thermik (2026-09-20)

* `simulation.ts`: Der Temperaturhub des Erzeugers wird mit dem **tatsächlichen
  Kreislaufvolumenstrom** gerechnet (`loopFlowM3h` aus dem Solver) statt mit der
  Pumpenvorgabe. Vorher: 0,5 m³/h angesetzt bei 0,11 m³/h Kreislauf → VL ~4,5× zu niedrig
  und Energie ohne Senke.
* `simulation.ts`: Bei einem Reihenpuffer **im Rücklauf** wird die RL-Kette in
  Strömungsrichtung durchlaufen (`topo.rlChain`); `stepBufferSeries()` liefert die
  Austrittstemperatur (= Pufferkopf vor dem Schritt), die den Erzeuger speist.
* `bufferStorage.ts`: `stepBufferSeries()` gibt die Austrittstemperatur zurück.
* `topology.ts`: `rlChain: ChainStep[]` (geordnete Gerätekette mit Zu-/Ablaufkanten) und
  Warnung `generator-pump-params-ineffective` (Erzeugerpumpe im selben Kreislauf wie die
  Netzpumpe → Volumenstrom-Vorgabe wirkungslos).
* `SimDataPoint`: neu `supplyTemp` (VL am Heizkreis) und `returnTemp` (gemischter
  Heizkreisrücklauf) → VL/RL sind erstmals sichtbar/prüfbar.
* Tests: `src/__tests__/seriesBuffer.test.ts` (8 Tests) – exakte
  $VL = T_\text{Pufferkopf} + P/(\dot m\rho c_p)$-Beziehung, „Verdrahtung entscheidet“
  (RL- vs. VL-Position liefern unterschiedliche Ergebnisse; vorher identisch),
  Speicherentladung bei gesperrtem Erzeuger, Wasserbilanz-Residual < 5 %.

**Bewusste Festlegungen in Schritt 3**

* Reihenpuffer **im Vorlauf** gezeichnet → nur Warnung, keine thermische Wirkung (der
  Speicher bleibt unangetastet). Die Zeichnung soll maßgeblich sein, deshalb keine stille
  „Als-ob-Rücklauf“-Interpretation mehr.
* Die Rohrwassermasse der Geräteleitungen (VL-/RL-Kette) wird **nicht** bilanziert: das
  Modell hat keinen Wasserspeicher-Zustand der Kette, und da diese Wärme nirgends als
  Senke auftaucht, entsteht daraus auch kein Bilanzresidual. (Abweichung zur ursprünglichen
  Planung in §5; bei Bedarf später über einen Kreiswasser-Zustand nachrüstbar.)

### Schritt 5+6 – Darstellung, Beispiele und Erzeuger-Volumenstrom (2026-09-20)

**Darstellung**

* `PipeEdge.tsx`: Leitungen werden nach Fluid-Rolle eingefärbt (VL rot, RL blau,
  Einlinien-Kanten indigo) und zeigen bei Geräteleitungen ein `VL`/`RL`-Kürzel im Label.
* `TopologyContext` (neu, in `App.tsx` gespeist): Topologie steht allen
  Darstellungskomponenten zur Verfügung, ohne dass eine Hydraulik gerechnet sein muss.
* `BufferSourceNode.tsx` (`BufferNode`): Anschluss-Etiketten auf Handle-Höhe
  (`VL ein` / `RL aus` / `VL aus` / `RL ein`) in VL-/RL-Farbe, Kennzeichnung der Topologie
  auf Deutsch, Live-Anzeige der Volumenströme beider Kreise (primär/sekundär).
* `RadiatorNode.tsx`: eigener RL-Ausgang (blau, `rl-out`) – der Rücklauf lässt sich nun
  sichtbar vom Heizkörper z. B. zum Puffer ziehen.
* `HeatGeneratorNode.tsx`: zeigt den Volumenstrom, den der Erzeuger durchströmt.
* `Charts.tsx`: Pufferschichten-Diagramm deutlich größer (75 → 148 px, Panel 342 → 424 px),
  größere Achsenbeschriftungen, Kopf/Boden hervor; Volumenstrom-Panel zusätzlich mit
  `Σ Heizkreis` und `Erzeugerpumpe` (variabel darstellbar).

**Erzeuger-/Primärkreis sichtbar gemacht**

* `topology.primaryEdgeIds` – Leitungen zwischen Erzeuger und Primärseite eines
  4-Anschluss-Puffers.
* `solvePrimaryCircuit()` in `hydraulics.ts`: löst den Primärkreis aus Rohrnetz +
  Erzeugerpumpen-Parametern (Druck-/Kennlinienmodi physikalisch, Volumenstrom-Vorgaben
  konfiguriert bzw. leistungsproportional). Ergebnis: `primaryFlowM3h`,
  `primaryPumpPressurePa` sowie Volumenstrom/Δp auf den Primärleitungen.
* `Simulation.ts`: Druck-/Kennlinienmodi des Primärkreises nutzen das Solver-Ergebnis;
  `SimDataPoint.buffer.generatorFlowM3h` = Volumenstrom, der den Erzeuger durchströmt.
* Rücklaufleitungen des Kundenkreises (Heizkörper → Sammler → Puffer) zeigen jetzt
  ebenfalls Volumenstrom und Δp (rückwärts von den Blättern aufsummiert).

**Beispiele & Tests**

* `examples/parallel_buffer.json` (4-Anschluss, leistungsproportionale Erzeugerpumpe,
  eigener Rücklauf-Sammler) und `examples/series_buffer.json` (2-Anschluss im Rücklauf,
  Erzeugerpumpe treibt den einzigen Kreis).
* `src/__tests__/examplesTopology.test.ts` (5 Tests): beide Netze ohne Warnung, alle
  Leitungen mit Volumenstrom, Wasserbilanz < 10 %, VL > RL; Primärvolumenstrom variabel
  und ≠ Heizkreisvolumenstrom; RL-Kette des Reihenpuffers korrekt; **Erzeuger-Rücklauf =
  Pufferboden** (Hochmischung) statt Heizkreisrücklauf.
* Primärkreis-Tests in `hydraulics.test.ts` (konstant / proportional / Druckmodus).

### Korrektur: Erzeuger-Rücklauftemperatur (2026-09-20)

Gemeldetes Fehlerbild: Im Erzeuger-Panel war „RL °C“ identisch mit dem Heizkreisrücklauf,
obwohl der Erzeuger bei Pufferbetrieb den **Pufferboden** ansaugt (Hochmischung des
Heizkreisrücklaufs im Puffer). Ursache war allein die **Anzeige**: `Charts.tsx` berechnete
für „RL“ den volumengewichteten Heizkreisrücklauf. Die Physik war korrekt
(`generatorOutletTemp(bufferTemps[0], …)`).

* `SimDataPoint.buffer.generatorReturnTemp` = Erzeuger-Eintritt (Pufferbetrieb:
  Pufferboden; sonst Austritt der RL-Kette bzw. Heizkreisrücklauf).
* `SimDataPoint.buffer.generatorSupplyTemp` = Austritt der Erzeugerpumpe
  ($T_\text{RL} + P/(\dot m_\text{prim}\,\rho c_p)$).
* Chart-Panel „Wärmeerzeuger“ zeigt jetzt `VL Erzeuger`, `RL Erzeuger` und den
  Regelsensor (gestrichelt); Erzeuger-Knoten zeigt `VL …/ RL … °C`; CSV-Export um
  `erzeuger_VL_C`, `erzeuger_RL_C`, `erzeuger_m3h` erweitert; der Energiebericht nutzt
  die echte Erzeuger-Vorlauftemperatur (statt der Sensortemperatur) für die SPF-Schätzung.

Nachweis am Originalnetz des Melders (Parallelpuffer, 10 kPa Erzeugerpumpe, Sensor
Pufferschicht 9): t = 600 min → Puffer oben/unten 45.0/43.8 °C, **Erzeuger VL/RL =
45.0/43.8 °C**, Heizkreis VL/RL = 45.0/35.6 °C, Wasserbilanz-Residual 1,3 %.

### Zeichenweise des Rücklaufpuffers (abgestimmt 2026-09-20)

**Entscheidung:** Der Heizkreis bleibt einadrig; der Rücklauf muss **nicht** an den
Heizkörpern gezeichnet werden. Der `in`-Anschluss des Reihenpuffers bleibt **frei** und
bedeutet „hier tritt der gemischte Heizkreisrücklauf ein". Gezeichnet wird nur:

```
Erzeuger —VL→ Pumpe → T-Stück → Heizkörper      (unverändert einadrig)
Erzeuger.cold-in ←— Puffer.out                  (die einzige neue Leitung)
```

* `TopologyInfo.implicitReturnPorts` nennt die Anschlüsse, die implizit gespeist werden
  (Reihenpuffer `in`, 4-Anschluss-Puffer `sec-bot`). Die UI weist dort darauf hin
  (`RL ein – Heizkreisrücklauf (implizit)` + gestrichelter Stummel am Anschluss).
* Reihenpuffer-Anschlüsse liegen jetzt bei 25 % (`RL ein`) und 75 % (`RL aus`), damit die
  Etiketten nicht mit dem Schichtbild kollidieren.
* Warnung **`series-buffer-not-in-return`**, wenn der Puffer nicht in die Rücklaufkette
  eingebunden ist (Ausgang offen oder Kette führt nicht zum Erzeuger). Der absichtlich
  offene Eingang ist **keine** Warnung.
* Der Heizkörper-Rücklauf-Anschluss (`rl-out`) wurde wieder entfernt: explizite Rückläufe
  sind nicht mehr nötig. Alternativ bleibt eine explizite Rücklaufzeichnung möglich
  (z. B. Sammler → Puffer `in`); dann ist der Anker die einspeisende Stelle.
* Beispiele angepasst: `examples/series_buffer.json` (nur eine neue Leitung, kein
  Rücklauf-Sammler) und `examples/parallel_buffer.json` (Sekundärrücklauf implizit).

#### Fehlerbehebung: keine Verbindungslinie nach Topologie-Wechsel (2026-09-20)

**Symptom:** An einem **frisch** angelegten Puffer, dessen Topologie auf „2-Anschluss"
umgestellt wurde, startet kein Zug: Cursor wird zum Fadenkreuz, aber es erscheint **keine
Verbindungslinie**; ebenso kommt kein Zug am `cold-in` des Erzeugers an.

**Ursache (im Browser reproduziert):** React Flow merkt sich die Anschlüsse eines Knotens
bei der Messung (`nodeLookup…internals.handleBounds`). Beim Umschalten der Puffer-Topologie
erscheinen die Anschlüsse `in`/`out`, aber die gemessenen Bounds enthalten weiterhin
`prim-top/prim-bot/sec-top/sec-bot`. `XYHandle.onPointerDown` bricht dann **still** ab:

```js
const fromHandleInternal = getHandle(nodeId, handleType, handleId, nodeLookup, connectionMode);
if (!fromHandleInternal) { return; }   // keine Linie, keine Meldung
```

Messreihe: Serien-Handle nach Topologie-Wechsel ❌ · ursprüngliche Parallel-Handles ✅ ·
frischer Erzeuger (`cold-in`) ✅ — d. h. der Erzeuger-Fall war nur die Folge des
abgebrochenen Puffer-Zugs. Zoom (Neumessung) half nicht; die Bibliothek ruft
`updateNodeInternals` **nicht** selbst auf (nur dokumentiert).

**Fix:**

* `BufferNode` (`BufferSourceNode.tsx`): `useUpdateNodeInternals()` +
  `useEffect(() => updateNodeInternals(id), [id, updateNodeInternals, d.topology])`
  → Neumessung beim Topologie-Wechsel.
* `App.tsx`: nach Änderungen am Handle-relevanten Aufbau (Knoten hinzugefügt/entfernt,
  Puffer-Topologie) werden alle Knoten neu vermessen – Signatur aus
  `id:topology` je Knoten, nicht bei jeder Positionsänderung (Drag).

**Hinweis:** Nach Änderungen *am Code* der Knoten-Komponenten (Handles) hilft nur ein
Neuladen der Seite, da Hot-Reload die Messung nicht erneut auslöst.


---

## 0. Abgestimmte Entscheidungen

| # | Entscheidung |
|---|--------------|
| 1 | **Weg A**: Kanten/Handles bekommen Rollen (`vl`/`rl`), Solver bildet **VL-Kette** + **RL-Kette**. Kein neuer, zwingender Adapterknoten. |
| 2 | Scope Stufe 1: **2-Anschluss im Rücklauf** (`series-return`) **und 4-Anschluss parallel**. |
| 3 | Zeichenparadigma: Heizkreis bleibt **1-adrig** (eine Linie = VL+RL), nur die Erzeuger-Seite wird 2-adrig. |
| 4 | Ein-Kreis-Schaltung (Reihenpuffer/Direkt): Volumenstrom kommt aus dem **Solver**; Generator-Pumpen-Volumenstromparameter werden ignoriert und als *nicht wirksam* markiert. |

---

## 1. Ursachenanalyse (reproduziert 2026-09-20)

Probenetz: Generator (4000 W konstant, „Primärpumpe 0,5 m³/h“), Puffer 300 L @ 45 °C
(`series-return`), Pumpe 8 kPa, 1 Heizkörper.

* Puffer im VL gezeichnet (`gen.hot-out → buf.in → pump → rad`) und Puffer im RL gezeichnet
  (`gen.hot-out → pump → rad → buf.in → gen.cold-in`) liefern **identische** Zeitreihen
  → die Verdrahtung ist für den Solver bedeutungslos.
* `getSupplyTemp()` rechnet den Generator-Hub mit `primaryFlowM3h` (0,5 m³/h) statt mit dem
  tatsächlichen Kreislaufvolumenstrom (0,111 m³/h) → VL ≈ 52 °C statt ≈ 77 °C,
  Energieüberschuss ohne Senke → Wasserbilanz-Residual sehr groß.
* `pipeR()` verdoppelt `length` (eine Kante = VL **und** RL) → der Rücklauf ist strukturell
  implizit; es existiert kein Ort für ein RL-Element.
* `sourceHandle`/`targetHandle` werden nie ausgewertet; `buffer` (parallel) filtert die
  Primärkanten in `solveHydraulics()` bzw. `buildSubtree()` heraus („nur zur Optik“).
* `SimDataPoint` hat kein Vorlauf-Temperaturfeld → VL/RL weder sichtbar noch validierbar.

---

## 2. Zielmodell

```
VL-Kette:   gen.hot-out ─(VL)─▶ [Pumpe] ─▶ [Puffer im VL*] ─▶ Kundenwurzel
Kundenkreis: Baum wie bisher (T-Stücke, Heizkörper) – 1-adrig, RL implizit
RL-Kette:   gemischter Kundenrücklauf ─▶ [Puffer: in → out] ─▶ gen.cold-in
```

* `R_System = R_VL-Kette + R_Baum + R_RL-Kette`; eine Kante zählt **einmal pro Rolle**
  (`both` = wie bisher zweimal) → alle bestehenden Netze rechnen numerisch identisch.
* Ein hydraulischer Kreis = **ein** Volumenstrom:
  $\Delta T_\text{Erzeuger} = P / (\dot m_\text{Solver} \cdot \rho c_p)$.
* 4-Anschluss: zwei getrennte Kreise (primär `hot-out → prim-top … prim-bot → cold-in`,
  sekundär `sec-top → Pumpe → Kunden → sec-bot`), thermisch über `stepBuffer()` gekoppelt.
* `*` 2-Anschluss im **Vorlauf** ist nicht Teil von Stufe 1 (Option für Stufe 3).

---

## 3. Datenmodell (`src/types/index.ts`)

```ts
export type PipeRail = 'vl' | 'rl' | 'both';

// PipeData:
rail?: PipeRail;   // optionaler Override; Standard ist ABGELEITET (nicht persistiert)
```

**Terminal-Rollen** (Tabelle in `engine/topology.ts`, keine Typänderung nötig):

| Knoten | `vl-in` | `vl-out` | `rl-in` | `rl-out` |
|---|---|---|---|---|
| `pump` | `in` *(neu)* | `out` | – | – |
| `heat-generator` | – | `hot-out` | `cold-in` | – |
| `buffer` `series-return` | – | – | `in` | `out` |
| `buffer` `parallel` | `prim-top` | `sec-top` | `sec-bot` | `prim-bot` |

* `rail` wird zur Laufzeit in `hydraulics.ts`/`topology.ts` aus den Handle-IDs abgeleitet
  (`classifyEdges()`), **nicht** in der Datei persistiert → keine inkonsistenten Altdaten.
* Kanten ohne typisierte Handles auf der Kundenseite ⇒ `both` (heutiges Verhalten).

---

## 4. Solver (`src/engine/hydraulics.ts`)

1. **neu** `src/engine/topology.ts`:
   * `classifyEdges(nodes, edges): Map<edgeId, PipeRail>`
   * `discoverChains(nodes, edges): { vlChain: ChainElement[]; rlChain: ChainElement[]; anchor: ... , warnings: TopologyWarning[] }`
   * `TopologyWarning`: `missing-cold-in`, `missing-rl-anchor`, `buffer-in-supply-line`,
     `ambiguous-return-chain`, `unused-generator-pump-params`, `pump-params-ineffective`
2. `pipeR(data, rail)` – `length`-Multiplikator: `both` → 2, `vl`/`rl` → 1.
3. `buildSubtree()`: keine Buffer-/Primärkanten-Hacks mehr; Traversal nur über `vl`-Kanten
   bzw. `both`-Kanten; ein `series-return`-Puffer wird **nicht** mehr als Pass-Through in den
   Baum eingehängt, sondern ist Teil der VL-/RL-Kette.
4. `solveHydraulics()`: `R_System = R_VL + R_Baum + R_RL`; Rückgabe erweitert um
   `edgeTemps`/`nodeSupplyTemps` und `chains` (für die Thermik).
5. Wurzel-/Moduslogik:
   * Wurzel = einspeisendes Element (Pumpe, Generator, `buffer.sec-top`).
   * Ein-Kreis-Schaltung: `Q` aus der Druck-/Kennlinienlösung; Volumenstromparameter des
     Generators sind wirkungslos → `warning: pump-params-ineffective`.
   * Generator ist einzige Pumpe ohne Druckmodus → Fehler („Druck-/Kennlinienmodus erforderlich“).

---

## 5. Thermik & Bilanz (`src/engine/simulation.ts`, `bufferStorage.ts`)

* `T_circ_return` = gemischter Kundenrücklauf (wie heute, `computeReturnTemps`).
* **RL-Kette** wird in Reihenfolge durchlaufen; jede Stufe transformiert `T`:
  * `buffer` (`series-return`): `stepBufferSeries(T, Q_loop, T_in, dt, cfg)` → `T_out = T[top]`
  * `pump`/Puffer im VL: `T_out = T_in` (adiabat)
* `T_gen_inlet` = Austritt der RL-Kette; `VL = T_gen_inlet + P / (\dot m_loop \rho c_p)`.
* `supplyTemp` für den Baum = Austritt der VL-Kette.
* 4-Anschluss: `stepBuffer()` unverändert; Primärvolumenstrom nur noch aus
  Generatorpumpen-Parametern (entkoppelt), sekundärer aus dem Solver.
* Wärmekapazität der Erzeugerleitungen (VL/RL-Kette) wird in `pipeStorageWh` bilanziert,
  damit die Wasserbilanz nicht durch unberücksichtigte Rohrmasse driftet.
* `SimDataPoint` erweitert: `supplyTemp` (VL am Kunden), `buffer.returnTemp` bzw.
  `genInletTemp`, `chains?: { vl: string[]; rl: string[] }`.

---

## 6. UI

* `PipeEdge.tsx`: `vl` = rot, `rl` = blau, `both` = wie heute; Label zeigt VL/RL-Temperatur
  (aus `SimDataPoint`/`HydraulicResult`).
* `App.tsx`: Warnbanner mit `TopologyWarning`s, betroffene Knoten/Kanten markiert.
* `PropertiesPanel.tsx`: Buffer-Panel erhält Hinweis „2-Anschluss = Einbau im Rücklauf“;
  Generator-Panel markiert in Ein-Kreis-Schaltung die wirkungslosen Pumpenparameter.
* `BufferSourceNode.tsx`: Handle-Tooltips an die neue Rollentabelle angleichen.
* `PumpNode.tsx`: neuer `in`-Handle (RL) links, `out` (VL) rechts.

---

## 7. Akzeptanzkriterien

1. **Regression**: `examples/*.json` liefern unveränderte Zeitreihen (Vergleichstest,
   Toleranz 1e-9 auf die letzten Datenpunkte von `radiators`, `totalFlowM3h`, `buffer`).
2. **Reihenpuffer**: lädt bei `T_RL > T_Puffer,boden`, entlädt sonst;
   `VL ≈ T_Puffer,Kopf + P/(\dot m \rho c_p)` (Toleranz 0,2 K);
   Wasserbilanz-Residual < 5 % (Ziel < 2 %).
3. **Parallelpuffer**: Primär-/Sekundärkreis getrennt gelöst, Energiebilanz wie heute besser
   (`unexplained / generatorHeat < 0,15`).
4. **Validierung**: fehlender `cold-in`, Puffer mit nur einem angeschlossenen Anschluss,
   Puffer im Vorlauf ⇒ Warnung/Fehler statt stiller Fehlrechnung.
5. **Sichtbarkeit**: VL/RL-Temperaturen im Chart und im Kanten-Label.

---

## 8. Reihenfolge

| Schritt | Inhalt | Tests |
|---|---|---|
| 1 | `engine/topology.ts` (Rollen, Ketten, Warnungen) | Unit-Tests Rollen/Ketten/Anker |
| 2 | `hydraulics.ts` (pipeR-Rolle, Baum ohne Hacks, `R_System`) | Regression Altzahlen + Widerstandstests |
| 3 | `simulation.ts` + `bufferStorage.ts` (Kette, Generatorhub, Bilanz) | Reihenpuffer, Wasserbilanz |
| 4 | Validierungswarnungen in `App.tsx` | – |
| 5 | UI: Kantenfarben, Labels, Panel-Hinweise | Build + manuelle Sicht |
| 6 | Beispiele (`series_buffer.json`, `parallel_buffer.json`), Doku, Memory | – |

## 9. Risiken / Details

* **Mehrere RL-Elemente**: Kette muss gerichtet und unverzweigt sein; Verzweigung/Zyklus ⇒ Warnung.
* **Rücklauf ohne Anker**: Element, dessen `rl-in` keinen eingehenden RL-Zweig hat, erhält den
  gemischten Kundenrücklauf. Mehrdeutigkeit ⇒ `ambiguous-return-chain`.
* **Performance**: Ketten werden einmal pro Solve ermittelt, nicht pro Zeitschritt-Unterschritt.
* **Stufe 3 (später, optional)**: 2-Anschluss im Vorlauf, hydraulische Weiche mit Δp,
  Mischpunkte, ggf. echter Kreis-Solver für Mehrfach-Erzeuger.

---

## 10. Nachtrag (2026-09-20): Fehler in der Druckverteilung – Massenbilanz

**Symptom** (gemeldet anhand `examples/hydra tool.json` mit kVs 0,4 vs.
`examples/hydra_kvs_hoch.json` mit kVs 2,5 – identische Netze, nur kVs getauscht):
Die abgegebene Heizenergie war in beiden Fällen fast gleich (~25,5/27,3 kWh), aber
die Wasserbilanz wies −52 % bzw. −137 % der Erzeugerwärme als „Berechnungsfehler" aus.

**Ursache**: In `solveHydraulics()` wurde der Kunden-Baum mit
`pumpPressure − dpMain` versorgt – also nur um den Verlust der **Hauptleitung**
entlastet. Die in Reihe liegende **Rücklaufkette** (`chainR(topology.rlChainEdgeIds)`,
hier Reihenpuffer → Erzeuger) steckte zwar in `R_system`, wurde aber vor der
Parallelverteilung **nicht** abgezogen. Folge am ersten Verteiler:

* Zufluss 1,0002 m³/h (aus `R_system`), Summe der Abflüsse 2,8767 m³/h.
* Da die Heizkörper-Wärme aus ihren Volumenströmen folgt
  ($Q = \dot m c_p (T_{VL} - T_{RL})$), wurde Wärme erzeugt, die der Erzeuger nie
  geliefert hat. Der Fehler wächst mit dem Verhältnis von RL-Kettenwiderstand zu
  Zweigwiderstand – deshalb reagierte er stark auf die kVs-Werte.

**Fix**: Vor der Verteilung werden **alle** Reihenanteile abgezogen:

```ts
const R_series = R_main
  + chainR(topology.vlUpstreamEdgeIds)
  + chainR(topology.rlChainEdgeIds);
const R_system = R_series + nodeR(downstream);
...
distributeNode(downstream, Math.max(0, pumpPressure - R_series * Q_total * Q_total), s, mainCap);
```

Damit gilt exakt $\sum \dot m_{Zweige} = \sqrt{\Delta p_{Baum}/R_{Baum}} = Q_{total}$.

**Wirkung** (beide Beispiele): Summe der Heizkörperströme = Kreisstrom (Fehler 1e-6),
Wasserbilanz-Residual **0,3 %** statt −52 % / −137 %, Heizkörperwärme ≈ 98 % der
Erzeugerwärme; Altnetze ohne RL-Kette bleiben zahlenmäßig unverändert (Regression
`legacy-baseline` unverändert). Abgesichert durch `src/__tests__/massBalance.test.ts`.
