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
| 4 | Validierungswarnungen im UI | ⬜ offen |
| 5 | UI: Kantenfarben VL/RL, Label-Temperaturen, Panel-Hinweise | ⬜ offen |
| 6 | Beispiele + Doku | ⬜ offen |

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
