# HydrA-Sim – Planungsdokument

> Simulationstool zur Veranschaulichung des hydraulischen Abgleichs

---

## 1. Projektziel

HydrA-Sim visualisiert interaktiv, wie sich der hydraulische Abgleich auf das Aufheizverhalten eines Heizkreises auswirkt. Nutzer können ein Rohrnetz grafisch aufbauen, Heizkörper konfigurieren und zeitliche Verläufe von Raumtemperaturen, Volumenströmen und Drücken beobachten.

---

## 2. Technologiestack

| Schicht | Technologie | Begründung |
|---|---|---|
| Framework | **React + TypeScript** | Komponentenmodell, Typsicherheit |
| Build | **Vite** | Schneller Dev-Server, kein Backend nötig |
| Netzwerk-Editor | **React Flow** (oder SVG/Canvas) | Drag-and-drop Knoten/Kanten für Rohrnetz |
| Diagramme | **Recharts** | Zeitreihen der Raumtemperaturen, Volumenströme |
| Styling | **Tailwind CSS** | Schnelles Layout |
| Physik-Engine | **Reines TypeScript** im Browser | Kein Backend, alles clientseitig |

---

## 3. Physikalische Grundlagen

### 3.1 Druckverlust im Rohr (Darcy-Weisbach, vereinfacht)

$$\Delta p = R \cdot L$$

$$R = \frac{\lambda \cdot \rho}{2 \cdot d} \cdot \left(\frac{\dot{V}}{A}\right)^2 \quad \left[\frac{\text{Pa}}{\text{m}}\right]$$

- $\lambda$: Reibungsbeiwert (vereinfacht nach Blasius für glatte Rohre: $\lambda = 0{,}316 \cdot Re^{-0{,}25}$)
- $d$: Innendurchmesser [m], $A$: Querschnittsfläche [m²]
- $\rho$: Dichte Heizwasser ≈ 975 kg/m³ (bei ~65 °C)
- $L$: **doppelte** eingegebene Länge (Vor- + Rücklauf)

### 3.2 Heizkörper – Wärmeleistung (EN 442)

$$\dot{Q} = \dot{Q}_{norm} \cdot \left(\frac{\Delta T_{log}}{\Delta T_{log,norm}}\right)^n$$

- Normbedingungen: 75/65/20 °C → $\Delta T_{log,norm} = 49{,}83\,\text{K}$
- Exponent $n$: **je Heizfläche einstellbar** (0,5–2,0; Standard $1{,}3$ – typisch für Plattenheizkörper, flachere Kurve für Konvektoren)
- $\Delta T_{log} = \frac{T_{VL} - T_{RL}}{\ln\left(\frac{T_{VL} - T_{Raum}}{T_{RL} - T_{Raum}}\right)}$
- Am Normpunkt ist $\Delta T_{log} = \Delta T_{log,norm}$, d. h. $\dot{Q} = \dot{Q}_{norm}$ **unabhängig von $n$**; der Exponent verdreht die Kennlinie um diesen Punkt (höheres $n$ ⇒ weniger Leistung bei abgesenkter Temperatur).

### 3.3 Ventil – Volumenstrom (kV-Wert)

$$\dot{V} = k_V \cdot \sqrt{\frac{\Delta p}{1\,\text{bar}}} \quad \left[\frac{\text{m}^3}{\text{h}}\right]$$

Der wirksame $k_V$-Wert ergibt sich aus dem **Ventileinsatz** (Typ + Voreinstellung) und der **Öffnung des Thermostatkopfs**, die von der Regelabweichung abhängt:

$$k_{V,eff} = k_V(\text{Typ}, \text{Voreinstellung}, \;\Delta T) \qquad \Delta T = T_{Soll} - T_{Raum}$$

Die Werte stammen aus der Ventileinsatz-Datenbank (`src/utils/valveInserts.ts`, Typen: AV9, Danfoss RA-N, Oventrop A, Danfoss RA-DV), zwischen den tabellierten Regelabweichungen wird linear interpoliert: 0 K ⇒ 0 (geschlossen), vollständig geöffnet ab ≈ 4 K. Ein Proportionalbereich als Eingabegröße entfällt; die bleibende Regelabweichung ergibt sich aus Kennlinie, Auslegungs-Regeldifferenz und Volumenstrom. Details: `VALVE_INSERTS.md`.

**Dynamische Ventile** (Differenzdruckregler, z. B. Danfoss RA-DV mit 50 mbar über dem Einsatz) begrenzen den Volumenstrom zusätzlich:

$$\dot{V} = \min\Big( k_{V,eff} \cdot \sqrt{\tfrac{\Delta p_{verfügbar}}{1\,\text{bar}}},\; k_{V,Einsatz} \cdot \sqrt{\tfrac{\Delta p_{reg}}{1\,\text{bar}}} \Big)$$

Der Regler hält seinen Differenzdruck über dem **Einsatz** konstant, der Durchfluss ist damit druckunabhängig; der überschüssige Druck wird im Regler abgebaut. Das Element **vor** dem Regler (beim RA-DV kV 0,6, so dass das Ventil bei 135 l/h die 0,1 bar Mindestdifferenzdruck des Datenblatts braucht) beschreibt den volumenstromabhängigen Druckverlust des Reglers selbst – daraus folgt ein mit dem Durchfluss quadratisch steigender Mindest-**Vordruck** $\Delta p_{nötig} = \Delta p_{reg} + (\dot V / k_{V,vor})^2 \cdot 1\,\text{bar}$. Reicht der Vordruck nicht, regelt der Regler nicht und es gilt die Reihenschaltung (beide Schreibweisen sind rechnerisch identisch). Der Solver begrenzt den Zweig hart und passt die Druckverteilung in einer Fixpunkt-Iteration an (nur wenn ein solches Ventil im Netz vorkommt).

Auslegung der Voreinstellung: `designValvePresets()` (`src/engine/valveDesign.ts`) wählt je Heizkörper die kleinste Stufe, die den Auslegungsvolumenstrom **bei der eingestellten Auslegungs-Regeldifferenz** durchlässt (bei geregelten Ventilen über den freigegebenen Volumenstrom).

### 3.4 Raummodell

$$C_{Raum} \cdot \frac{dT_{Raum}}{dt} = \dot{Q}_{HK} - \dot{U} \cdot (T_{Raum} - T_{aussen})$$

- $C_{Raum}$: Thermische Kapazität [Wh/K] (konfigurierbar)
- $\dot{U}$: Wärmedurchgangsverlust [W/K] (konfigurierbar)
- $T_{aussen}$: Außentemperatur (global, feste Eingabe)
- Euler-Vorwärts-Integration mit einstellbarer Zeitschrittweite (typisch 30–60 s)

**Heizlast** (stationärer Verlust bei der Raumtemperatur):

$$Q_{Heiz} = \dot{U} \cdot (T_{Raum} - T_{aussen}) \qquad [\text{W}]$$

Als Raumtemperatur dient die **Starttemperatur des Raums** (`roomStartTemp`) – dieselbe Bezugsgröße wie im statischen Abgleich und in der Ventilkennlinie; Standardwerte siehe 4.2.
Umrechnung in beide Richtungen: $\dot{U} = Q_{Heiz} / (T_{Raum} - T_{aussen})$. Im Heizkörper-Panel sind Wärmeabfluss [W/K] und Heizlast [W] beide ein- und ausgebbar – sie beschreiben dieselbe Zustandsgröße (`designHeatLoadW()`, `roomHeatLoss`), die Heizlast folgt sonst immer aus Wärmeabfluss und Temperaturen. Die Heizlast ist zugleich die Auslegungsgröße der Ventilvoreinstellung (3.3).

**Gleichgewichtstemperatur $T_\infty$** (stationärer Zustand, $dT_{Raum}/dt = 0$):

$$\dot{Q}_{HK}(\dot{V}(T_\infty), T_{VL}, T_\infty, \dot{Q}_{norm}, n) = \dot{U} \cdot (T_\infty - T_{aussen})$$

Beide Seiten hängen von $T_\infty$ ab: die Wärmeabgabe über $\Delta T_{log}$ **und** über den Volumenstrom, denn das Thermostatventil öffnet, wenn der Raum kälter wird ($\dot V$ aus der Ventilkennlinie bei $\Delta T = T_{Soll} - T_\infty$, siehe 3.3). Die Gleichung wird deshalb mit einer Wärmeleistungs-Funktion $\dot Q_{HK}(T_{Raum})$ per **Bisektion** gelöst (`computeEquilibriumRoomTemp()`, Toleranz 0,01 K; die obere Schranke wird aufgezogen, bis die Wärmeabgabe den Verlust nicht mehr deckt). `radiatorEquilibriumTemp()` liefert die Größe für einen Heizkörper inklusive Ventilstellung.

Wichtig: Das Ergebnis ist eine Eigenschaft des **stationären Zustands** und damit unabhängig vom aktuellen Betriebspunkt. Auch wenn das Ventil gerade geschlossen ist (Raum auf Sollwert, statisch 0 W) ergibt sich eine sinnvolle Temperatur – nicht die Außentemperatur.
Angezeigt als Spalte „T_Gleichgew.“ im Hydraulikbericht und als „T∞“ am Heizkörperknoten (nur im statischen Abgleich, nicht während der Simulation).
Praktischer Nutzen: zeigt sofort, welche Raumtemperatur sich mit dem eingestellten Volumenstrom, der gewählten Heizfläche und der Ventilvoreinstellung einstellt – unabhängig von der Anfangs-/Starttemperatur.

### 3.5 Hydraulisches Netzwerk – Lösung

Das Netz wird als gerichteter Graph modelliert. Die Drücke an Knoten und Volumenströme in Zweigen werden iterativ gelöst:

1. **Kirchhoff I**: Summe der Volumenströme in jedem Knoten = 0
2. **Kirchhoff II**: Druckverlust entlang jeder Masche schließt sich
3. Iterationsverfahren: **Newton-Raphson** (oder vereinfachte Hardy-Cross-Iteration)

Die Pumpe liefert als Randbedingung:
- **Ausbaustufe 1**: konstanter Differenzdruck $\Delta p_{Pumpe}$
- **Ausbaustufe 1b**: konstanter Volumenstrom
- **Ausbaustufe 2**: Kennlinie $\Delta p = f(\dot{V})$ (quadratisches Polynom)

---

## 4. Datenmodell

### 4.1 Netzwerk-Graph

```typescript
interface Node {
  id: string;
  type: 'source' | 'pump' | 'tee' | 'radiator' | 'buffer' | 'heat-generator' | 'flow-bypass';
  position: { x: number; y: number };
}

interface Pipe {
  id: string;
  from: string; // Node-ID
  to: string;   // Node-ID
  innerDiameter: number;  // mm
  length: number;         // m (Eingabe; Berechnung: × 2)
}
```

### 4.2 Heizkörper

```typescript
interface Radiator {
  nodeId: string;
  nominalPower: number;       // W bei 75/65/20
  exponent: number;           // EN 442 Exponent n, Standard 1,3 (einstellbar)
  kVs: number;                // m³/h (max. Ventilöffnung) – nur ohne Ventileinsatz (Altdaten)
  valveType?: string;         // Ventileinsatz-Typ, z. B. 'AV9'
  valvePreset?: number;       // Voreinstellung 1..9
  thermostat: {
    targetTemp: number;       // °C, 12–28 (Standard 21)
  };
  room: {
    startTemp: number;        // °C (Standard 20)
    heatCapacity: number;     // Wh/K
    heatLoss: number;         // W/K  (Heizlast = heatLoss × (startTemp − T_außen) [W])
  };
}
```

### 4.3 Pumpe (Ausbaustufe 1)

```typescript
interface Pump {
  mode: 'constant-pressure' | 'constant-flow' | 'curve';
  constantPressure?: number;  // Pa
  constantFlow?: number;      // m³/h
  curve?: { flow: number; pressure: number }[]; // Stützpunkte
}
```

### 4.4 Wärmequelle (Ausbaustufe 1)

```typescript
interface HeatSource {
  supplyTemp: number;  // °C, konstant
}
```

---

## 5. UI-Struktur

```
┌─────────────────────────────────────────────────────────┐
│  HydrA-Sim                               [Simulation ▶] │
├──────────────┬──────────────────────────┬───────────────┤
│              │                          │               │
│  Werkzeuge   │   Netzwerk-Editor        │  Eigenschaften│
│  ─────────   │   (Canvas / React Flow)  │  (selektiertes│
│  □ Rohr      │                          │   Element)    │
│  ⊢ T-Stück   │   [Pumpe]──[Rohr]──[T]  │               │
│  ⊡ Heizkörper│              ├──[HK1]   │  ○ Pumpe      │
│              │              └──[HK2]   │    Δp: 5000 Pa│
│  Globale     │                          │               │
│  Parameter   │                          │  ○ Heizkörper │
│  ─────────   │                          │    Q: 1500 W  │
│  T_VL: 70°C  │                          │    kVs: 0.4   │
│  T_aussen:-5 │                          │    T_soll: 20°│
│              │                          │    PB: 2 K    │
└──────────────┴──────────────────────────┴───────────────┘
│  Zeitreihen: T_Raum1 ── T_Raum2 ──  |  V̇_HK1 ── V̇_HK2 │
│  [Diagramm-Bereich]                                      │
└─────────────────────────────────────────────────────────┘
```

### Panels im Detail

| Panel | Inhalt |
|---|---|
| **Werkzeuge** | Elemente per Drag-and-drop in Canvas ziehen; globale Parameter (T_VL, T_außen, Simulationsdauer, Zeitschritt) |
| **Netzwerk-Editor** | Interaktiver Canvas; Knoten verbinden durch Klick auf Ports; Rohre als Kanten mit Längen-/Durchmesser-Label |
| **Eigenschaften** | Kontextabhängiges Panel für gewählten Knoten/Kante |
| **Zeitreihen** | Temperatur- und Volumenstromverläufe nach Simulation |

**Zahlenfelder** (`src/components/NumberInput.tsx`): Text wird lokal gehalten und erst beim Verlassen übernommen (dadurch bleibt das Feld leerbar); Werte lassen sich zusätzlich mit dem **Mausrad** schrittweise ändern (Schrittweite = `step`, begrenzt auf min/max). Das Mausrad wird über einen nativen Listener mit `{ passive: false }` behandelt – React registriert `onWheel` passiv, dort wäre `preventDefault()` wirkungslos und das Panel würde mitscrollen.

**kVs-Snapshots** (Werkzeugkasten, `src/utils/valveSnapshots.ts`): Ein Snapshot speichert je Heizkörper die **Kombination** aus Thermostat-Zieltemperatur, Ventileinsatz, Ventil-kVs und Voreinstellung (nur diese vier Werte zusammen beschreiben den Ventilzustand). Laden setzt alle vier Werte zurück; Heizkörper ohne Eintrag bleiben unverändert. Beim Laden eines Netzes wird automatisch ein „Basis"-Snapshot des geladenen Zustands angelegt. Ältere Snapshots mit nur kV-Werten werden weiterhin gelesen (`values`/`presets`).

**Projekte im lokalen Speicher** (`src/utils/localStore.ts`, `StorageModal`): Neben JSON-Datei und Share-Link lassen sich Projekte im Browser ablegen – **jedes Speichern erzeugt eine neue Version**, alte Fassungen bleiben bis zum Löschen erhalten (einzelne Version oder ganzes Projekt). Titelleiste: „💾 Lokal" speichert, „🗄 Projekte" öffnet die Verwaltung. Details: `LOCAL_STORAGE.md`.

**Startprojekt**: Die Anwendung startet mit dem Standardprojekt aus `examples/hydra-sim-standardprojekt.json` (Name „Standardprojekt", Außentemperatur −12 °C). Netz, globale Parameter und Projektname stammen aus dieser Datei, sie ist damit die einzige Quelle für das Startnetz (Test-Helfer und Regressionsfall lesen dieselbe Datei).

**Knotentypen**: `source`, `pump`, `tee`, `radiator`, `heat-generator`, `buffer` und `flow-bypass`. Der frühere Kombi-Knoten `buffer-source` (Puffer + Erzeuger in einem Knoten) wurde **entfernt**; Altdaten mit diesem Knoten werden nicht mehr unterstützt (Rückwärtskompatibilität bewusst aufgegeben).

---

## 6. Implementierungsphasen

### Phase 1 – Grundgerüst & Netzwerk-Editor
- [ ] Vite + React + TypeScript Projekt anlegen
- [ ] Tailwind CSS einrichten
- [ ] React Flow (oder eigene Canvas-Implementierung) integrieren
- [ ] Knoten-Typen: Quelle, Pumpe, T-Stück, Heizkörper
- [ ] Rohr-Kanten mit editierbaren Eigenschaften (Länge, Durchmesser)
- [ ] Eigenschaftspanel (rechte Sidebar)

### Phase 2 – Physik-Engine (hydraulisch)
- [ ] Datenstrukturen für Netzwerk-Graph
- [ ] Druckverlust-Berechnung pro Rohr
- [ ] kV-Wert-Berechnung pro Ventil
- [ ] Hardy-Cross / Newton-Raphson Solver für Volumenströme
- [ ] Pumpen-Randbedingung (konstanter Druck)

### Phase 3 – Thermisches Modell & Zeitreihen-Simulation
- [ ] Raummodell (Euler-Integration)
- [ ] Heizkörper-Leistungsberechnung (EN 442)
- [ ] Thermostatventil-Regelung
- [ ] Simulationsschleife mit einstellbarer Zeitschrittweite
- [ ] Ergebnis-Zeitreihen (T_Raum, V̇, Q per Heizkörper)

### Phase 4 – Visualisierung der Ergebnisse
- [ ] Recharts-Zeitreihendiagramme
- [ ] Farbcodierung der Knoten nach Temperatur / Volumenstrom im Editor
- [ ] Export der Zeitreihendaten (CSV)

### Phase 5 – Pufferspeicher & Primärkreis *(Ausbaustufe 2)*
- [ ] Pufferspeicher-Modell mit Schichtung
  - Diskretisierung in N Schichten (z. B. 10–20)
  - Auftriebsgetriebene Umschichtung (wenn kälter über wärmer)
  - Turbulente Durchmischung: $\dot{m}_{mix} = \alpha \cdot |\dot{m}|$ pro Schichtgrenze
- [ ] Primärpumpe mit Kennlinie
- [ ] Wärmeerzeuger mit einstellbarer min/max-Leistung
- [ ] Regelung für Wärmeerzeuger in Abhängigkeit von
  - Puffertemperatur oder alternativ
  - Vorlauftemperatur Sekundär
- [ ] Hydraulische Kopplung Primär ↔ Sekundär (Weiche / Pufferein-/auslass)

---

## 7. Berechnungsdetails – Pufferspeicher (Ausbaustufe 2)

### Schichtmodell

Der Speicher wird in $N$ Schichten gleicher Höhe diskretisiert:

$$C_i \cdot \frac{dT_i}{dt} = \dot{m}_{in} \cdot c_p \cdot T_{in} - \dot{m}_{out} \cdot c_p \cdot T_i + \dot{Q}_{leitung,i} + \dot{Q}_{mix,i}$$

**Netto-Massenstrom** zwischen Primär- und Sekundärkreis:

$$\dot{m}_{netto} = \dot{m}_{primär} - \dot{m}_{sekundär}$$

- $\dot{m}_{netto} > 0$: Überschuss fließt von oben nach unten (Beladung überwiegt)
- $\dot{m}_{netto} < 0$: Entladung überwiegt, Rücklauf steigt auf

**Turbulente Durchmischung** (vereinfacht nach Bahnfleth/Musser):

$$\dot{Q}_{mix,i} = \lambda_{eff} \cdot A_{quer} \cdot \frac{T_{i+1} - T_i}{\Delta z}$$

Effektive thermische Leitfähigkeit bei turbulenter Strömung:

$$\lambda_{eff} = \lambda_{Wasser} + \alpha_{turb} \cdot \rho \cdot c_p \cdot |\dot{V}| / A_{quer}$$

mit $\alpha_{turb} \approx 0{,}01$–$0{,}05$ (empirischer Faktor, konfigurierbar).

---

## 8. Offene Fragen / Entscheidungspunkte

| # | Frage | Optionen |
|---|---|---|
| 1 | Netzwerk-Editor-Bibliothek | React Flow (fertig, lizenziert) vs. eigener SVG-Canvas (mehr Kontrolle) |
| 2 | Solver-Genauigkeit | Hardy-Cross (einfacher) vs. Newton-Raphson (schneller konvergent) |
| 3 | Anzahl Schichten im Puffer | 10 (schnell) vs. 20 (genauer) |
| 4 | Rücklauftemperatur-Berechnung | Aus Energiebilanz am HK (iterativ) vs. vereinfachte Spreizung |
| 5 | Datenexport | CSV reicht? Oder auch JSON-Export des Netzwerks zum Speichern/Laden? |
| 6 | Mobile / Responsive | Nur Desktop-Browser als Ziel? |

---

## 9. Offene technische Anmerkungen

- Euler-Integration kann bei großen Zeitschritten instabil werden → Zeitschritt automatisch begrenzen auf $\Delta t < C_{min} / \dot{U}_{max}$
- Hydraulischer Solver muss bei jedem Thermostat-Schritt neu ausgeführt werden (Ventilstellung ändert Netzwerk)
- Für realistische Rücklauftemperatur: Iteration über Rücklauftemp nötig, da $\Delta T_{log}$ von ihr abhängt
- Mindest-Öffnung des Thermostatventils = 0 (vollständiges Schließen möglich)

---

*Erstellt: 2026-09-16 | Version: 0.1-draft*
