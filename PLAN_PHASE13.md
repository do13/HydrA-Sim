# Plan: Phase 13 – Wärmeerzeuger-Entkopplung & Erweiterter Pufferspeicher

> Status: **Entwurf v2** – berücksichtigt Feedback vom 2026-09-18

---

## Übersicht der Änderungen

Aktuell sind Pufferspeicher und Wärmeerzeuger in einem einzigen `buffer-source`-Knoten zusammengefasst. Die Überarbeitung trennt beides und ermöglicht zwei Hydraulik-Topologien:

| Topologie | Pumpen | Puffer-Anschlüsse | Typischer Einsatz |
|-----------|--------|-------------------|-------------------|
| **Parallelhydraulik** (4-Anschluss) | Primärpumpe (Generator) + Sekundärpumpe | 4 Handles (prim-top/bot, sec-top/bot) | Heizkessel + Heizkreis entkoppelt |
| **Reihen-Rücklaufspeicher** (2-Anschluss) | **Nur Primärpumpe** (Generator) | 2 Handles (in, out) – in Reihe im Rücklauf | Wärmepumpe, kurze Taktzyklen vermeiden |

Zusätzlich neu: **Intelligentes Überströmventil** (Mindestvolumenstrom-Bypass).

---

## 1. Neue / geänderte Typen (`src/types/index.ts`)

### 1.1 `LockoutPeriod`

```typescript
export type LockoutPeriod = {
  startTime: number; // Sekunden
  endTime: number;   // Sekunden
};
```

### 1.2 `GeneratorSensor`

```typescript
export type GeneratorSensor =
  | { type: 'buffer-layer'; layerIndex: number } // 0 = Boden, N-1 = Kopf
  | { type: 'node'; nodeId: string };            // Rücklauftemperatur an Netzknoten
```

### 1.3 `HeatGeneratorData` – Wärmeerzeuger (neuer Knoten)

```typescript
export type HeatGeneratorData = Record<string, unknown> & {
  label: string;
  description?: string;
  // Betriebsart
  mode: 'variable' | 'on-off' | 'constant';
  maxPower: number;         // W
  minPower: number;         // W (Untergrenze Modulation; 0 = hartes Ein/Aus)
  // Modus "variable": Proportionalregler auf Zieltemperatur
  targetTemp: number;       // °C
  proportionalBand: number; // K (Temperaturdifferenz für 0→100% Leistung, konfigurierbar)
  sensor: GeneratorSensor;
  // Modus "on-off"
  onTemp: number;           // °C (Einschalten wenn Sensor < onTemp)
  offTemp: number;          // °C (Ausschalten wenn Sensor > offTemp)
  // Primärpumpe
  pumpMode: 'proportional' | 'constant' | 'follow-secondary';
  pumpMinFlow: number;      // m³/h (bei minPower, proportional-Modus)
  pumpMaxFlow: number;      // m³/h (bei maxPower, proportional-Modus)
  pumpConstantFlow: number; // m³/h (konstant-Modus)
  // Sperrzeiten
  lockoutPeriods: LockoutPeriod[];
};
```

> **Primärpumpe als einzige Kreispumpe**: Wenn der `heat-generator` direkt mit dem Heizkreis
> verbunden ist (Reihen-Rücklaufspeicher oder kein Puffer), treibt seine Primärpumpe den
> gesamten Hydraulik-Kreislauf an – kein separater `pump`-Knoten nötig.

### 1.4 `BufferData` – Pufferspeicher (Erzeuger-Parameter entfernt)

```typescript
export type BufferData = Record<string, unknown> & {
  label: string;
  description?: string;
  topology: 'parallel' | 'series-return'; // NEU
  bufferVolume: number;    // L
  bufferLayers: number;
  bufferInitTemp: number;  // °C
  bufferHeatLoss: number;  // W/K
  turbulenceFactor: number;
};
```

### 1.5 `FlowBypassData` – Überströmventil (neuer Knoten)

```typescript
export type FlowBypassData = Record<string, unknown> & {
  label: string;
  description?: string;
  minFlow: number;          // m³/h – Mindestvolumenstrom (bei Unterschreitung öffnet Ventil)
  kVs: number;              // m³/h – Ventil-Durchflusskoeffizient bei voll geöffnet
  proportionalBand: number; // m³/h – Regelzone (0→100% über diesen Bereich unterhalb minFlow)
  // Beispiel: minFlow=0.3, band=0.1 → bei 0.2 m³/h = 100% offen, bei ≥0.3 = geschlossen
};
```

### 1.6 Neue Node-Typen (Union + Kind)

```typescript
export type HeatGeneratorNodeT = Node<HeatGeneratorData, 'heat-generator'>;
export type BufferNodeT         = Node<BufferData,        'buffer'>;
export type FlowBypassNodeT     = Node<FlowBypassData,    'flow-bypass'>;

export type HydraNode = SourceNodeT | PumpNodeT | TeeNodeT | RadiatorNodeT
                      | HeatGeneratorNodeT | BufferNodeT | FlowBypassNodeT
                      | BufferSourceNodeT; // bleibt als Legacy

export type HydraNodeKind = 'source' | 'pump' | 'tee' | 'radiator'
                           | 'heat-generator' | 'buffer' | 'flow-bypass'
                           | 'buffer-source'; // Legacy
```

---

## 2. Neuer Knoten: `HeatGeneratorNode.tsx`

**Visuell:** Flammen-Icon, Label, Betriebsart, aktueller Status (Leistung in % / Ein / Aus / Gesperrt)

**Handles:**

| Handle-ID  | Typ            | Bedeutung |
|-----------|----------------|-----------|
| `cold-in` | source+target  | Kalt-Eingang (Primärrücklauf, von Pufferboden oder Heizkreisrücklauf) |
| `hot-out` | source+target  | Warm-Ausgang (Primärvorlauf, zu Pufferkopf oder Heizkreisvorlauf) |

---

## 3. Geänderter Knoten: `BufferNode.tsx` (ehem. `BufferSourceNode.tsx`)

### Topologie `'parallel'` – 4-Anschluss-Pufferspeicher

| Handle-ID   | Position       | Bedeutung |
|------------|----------------|-----------|
| `prim-top` | links oben     | Primärvorlauf **ein** (heiß vom Erzeuger) |
| `prim-bot` | links unten    | Primärrücklauf **aus** (kalt zum Erzeuger) |
| `sec-top`  | rechts oben    | Sekundärvorlauf **aus** (heiß → Heizkreis) |
| `sec-bot`  | rechts unten   | Sekundärrücklauf **ein** (kalt ← Heizkreis) |

**Mehrfachverbindungen an einem Anschluss:** Jeder Handle hat übereinanderliegende
`source`- und `target`-Handles, sodass Kanten in beide Richtungen gleichzeitig möglich sind.
Im Simulator: Zu- und Abflüsse aller Kanten summiert → **Netto-Differenz-Volumenstrom**.

```
Beispiel prim-top:
  Q_netto_ein = Σ(Zuflüsse zu prim-top) − Σ(Abflüsse von prim-top)
  positiv → Puffer wird oben geladen (z.B. Generator + Solarthermie)
  negativ → Puffer gibt oben Wärme ab (z.B. Direktentnahme)
```

### Topologie `'series-return'` – 2-Anschluss-Rücklaufspeicher

| Handle-ID | Position | Bedeutung |
|----------|----------|-----------|
| `in`     | links    | Eingang (kalt, vom Heizkreisrücklauf) |
| `out`    | rechts   | Ausgang (etwas wärmer, zum Generator-Eingang) |

Der Puffer liegt **in Reihe** im Rücklaufstrang. Es gibt nur **eine** Kreispumpe.

```
[Generator Pump]──hot-out──▶ VL Supply ──▶ Heizkreis ──▶ RL Return
       ▲                                                       │
  cold-in ◀── [Puffer out] ◀── [Puffer] ◀── [Puffer in] ◀────┘
```

---

## 4. Neuer Knoten: `FlowBypassNode.tsx` (Überströmventil)

**Funktion:** Bypass-Strecke, die bei zu geringem Gesamtvolumenstrom öffnet und den
Mindestvolumenstrom für den Wärmeerzeuger sicherstellt.

**Typische Verschaltung:**
```
Supply VL ──▶ [TeeNode] ──▶ Heizkreis / Heizkörper ──▶ [TeeNode] ──▶ Return RL
                  │                                           ▲
                  └──────────▶ [Überströmventil] ────────────┘
```

**Regelungslogik (Wert des vorherigen Zeitschritts verwendet):**
```
deviation = max(0, minFlow − lastCircuitFlow)
pos       = clamp(deviation / proportionalBand, 0, 1)
```

**Im hydraulischen Solver:** Verhält sich wie ein `radiator`-Leaf-Node; Ventilöffnung
wird vom Simulator gesetzt (nicht durch Thermostat).

---

## 5. Hydraulischer Solver (`src/engine/hydraulics.ts`)

### 5.1 Erkennung des Pumpen-Wurzelknotens

Neue Priorität (bisher nur `pump`):
1. `pump`-Knoten (wie bisher)
2. `heat-generator`-Knoten, wenn kein `pump` vorhanden (Primärpumpe als Kreispumpe)
3. `buffer`-Knoten mit `topology='parallel'` → liefert Vorlauftemperatur von `sec-top`

### 5.2 Primärkreis-Filter (Parallel-Puffer)

Kanten an `prim-top`/`prim-bot` eines `buffer`-Knotens werden beim Sekundärkreis-Solve
herausgefiltert – der Primärkreis wird ausschließlich im Simulations-Schritt über die
Generator-Pumpenparameter verwaltet.

### 5.3 Reihen-Rücklaufspeicher im Solver

`buffer` mit `topology='series-return'` wird als **Pass-Through-Element** in den
Hydraulik-Baum eingebaut (vernachlässigbarer Druckverlust). Die Austrittstemperatur
stammt aus dem Puffer-Thermalmodell des vorigen Zeitschritts.

### 5.4 `flow-bypass`-Knoten

Wird als Leaf-Node behandelt (analog zu Radiator). Die Ventilöffnung wird vom Simulator
über die `valvePositions`-Map gesetzt.

---

## 6. Simulations-Engine

### 6.1 `bufferStorage.ts` – Neue Funktionen

```typescript
/** Temperatur am konfigurierten Sensor */
export function getGeneratorSensorTemp(
  bufferTemps: number[],
  sensor: GeneratorSensor,
  nodeReturnTemps: Map<string, number>
): number;

/** Proportionalregler: Leistung → Zieltemperatur */
export function computeVariablePower(
  sensorTemp: number, targetTemp: number,
  proportionalBand: number, maxPower: number, minPower: number
): number;
// P = clamp( (targetTemp − sensorTemp) / proportionalBand × maxPower, minPower, maxPower )

/** Sperrzeitprüfung */
export function isLockoutActive(lockoutPeriods: LockoutPeriod[], timeSec: number): boolean;

/** Primärpumpen-Volumenstrom */
export function computePrimaryFlow(
  pumpMode: HeatGeneratorData['pumpMode'],
  currentPower: number, maxPower: number, minPower: number,
  pumpMinFlow: number, pumpMaxFlow: number, pumpConstantFlow: number,
  secondaryFlowM3h: number
): number;

/** Reihen-Rücklaufspeicher: Ein-Strom-Durchströmung */
export function stepBufferSeries(
  T: number[], Q_m3s: number, T_in: number, dt: number, cfg: BufferConfig
): void;
// Vereinfacht: Q_prim = Q_sec = Q_circuit, T_in am "kalten" Ende
```

### 6.2 `simulation.ts` – Erweiterungen

Pro Zeitschritt:
1. Sensor-Temperatur lesen (`getGeneratorSensorTemp`)
2. Sperrzeit prüfen (`isLockoutActive`)
3. Generatorleistung berechnen (modeabhängig)
4. Primärpumpen-Volumenstrom berechnen (`computePrimaryFlow`)
5. Überströmventil-Öffnung(en) auf Basis letzter Schritt setzen (`valvePositions`)
6. Hydraulik-Solve aufrufen
7. Pufferspeicher-Step (parallel: `stepBuffer`, series-return: `stepBufferSeries`)

**Erweitertes `SimDataPoint.buffer`:**
```typescript
buffer?: {
  layerTemps: number[];
  topTemp: number;
  bottomTemp: number;
  generatorPowerW: number;
  generatorPowerPercent: number;  // 0–100 %
  primaryFlowM3h: number;
  generatorOn: boolean;
  sensorTemp: number;
  lockoutActive: boolean;
};
```

---

## 7. UI-Komponenten

### 7.1 `HeatGeneratorPanel` in `PropertiesPanel.tsx`

- **Bezeichnung & Beschreibung**
- **Betriebsart**: Variable Leistung | Ein-Aus | Konstant
- **Leistungsgrenzen**: Maximalleistung (W), Minimalleistung (W)
- **Variable Leistung** *(nur wenn mode='variable')*:
  - Zieltemperatur (°C)
  - Proportionalband (K) – konfigurierbar
  - Sensor: Radio-Buttons "Pufferspeicher-Schicht" | "Netzknoten"
    - Pufferspeicher-Schicht: Dropdown (Schicht 0 = Boden bis N-1 = Kopf)
    - Netzknoten: Dropdown aller Knoten im Netz (ID + Label)
- **Ein/Aus-Regelung** *(nur wenn mode='on-off')*:
  - Einschalt- / Ausschalttemperatur (°C), Sensor-Auswahl (wie oben)
- **Primärpumpe**:
  - Modus: Proportional zur Leistung | Konstanter Volumenstrom | Gleich Sekundärkreis
  - Proportional: Min-Volumenstrom (m³/h) + Max-Volumenstrom (m³/h)
  - Konstant: Volumenstrom (m³/h)
- **Sperrzeiten**: Tabelle mit Start/Ende (hh:mm), Inline-Editierung, Zeile hinzufügen/löschen

### 7.2 `BufferPanel` (aktualisiert)

- Topologie-Auswahl: Parallelhydraulik (4-Anschluss) | Reihen-Rücklaufspeicher (2-Anschluss)
- Erzeuger-Parameter vollständig entfernt
- Info: Schichtnummern für Sensor-Auswahl

### 7.3 `FlowBypassPanel` in `PropertiesPanel.tsx`

- Mindestvolumenstrom (m³/h)
- kVs (m³/h)
- Proportionalzone (m³/h)

### 7.4 `Toolbar.tsx`

- Neuer Button "🔥 Wärmeerzeuger"
- Neuer Button "↩ Überströmventil"

### 7.5 Charts – eigenes Generator-Panel

Separates Diagramm-Panel (sichtbar wenn Generator vorhanden):
- Kurve: Generatorleistung W (Y-links)
- Kurve: Sensor-Temperatur + Zieltemperatur °C (Y-rechts)
- Sperrzeiten als graue Hintergrundrechtecke

---

## 8. Migration (`src/utils/export.ts`, `src/App.tsx`)

| Situation | Aktion |
|-----------|--------|
| `buffer-source`-Knoten beim Laden | → `buffer` (topology='parallel') + neuer `heat-generator`-Knoten mit migrierten Parametern + Verbindungs-Kanten |
| Kein `heat-generator` bei vorhandenem `buffer` | `heat-generator`-Knoten mit Standardwerten erstellen |

---

## 9. Geänderte Dateien

| Datei | Art |
|------|-----|
| `src/types/index.ts` | `LockoutPeriod`, `GeneratorSensor`, `HeatGeneratorData`, `BufferData` (Topologie), `FlowBypassData` |
| `src/engine/bufferStorage.ts` | Sensor, Regler, Sperrzeit, `stepBufferSeries()` |
| `src/engine/simulation.ts` | Generator/Puffer/Bypass-Logik, variable Regelung |
| `src/engine/hydraulics.ts` | Generator als Pumpen-Wurzel, Primärkreis-Filter, Bypass-Leaf, Series-Puffer |
| `src/components/nodes/BufferSourceNode.tsx` | 4 bzw. 2 Handles je nach Topologie (umbenennen) |
| `src/components/nodes/HeatGeneratorNode.tsx` | **NEU** |
| `src/components/nodes/FlowBypassNode.tsx` | **NEU** |
| `src/components/PropertiesPanel.tsx` | HeatGeneratorPanel, FlowBypassPanel, BufferPanel |
| `src/components/Toolbar.tsx` | 2 neue Buttons |
| `src/components/Charts.tsx` | Generator-Panel |
| `src/App.tsx` | Neue Knoten-Typen, Migration |
| `src/utils/export.ts` | Migration beim Laden |
| `examples/heat_generator_parallel.json` | **NEU** |
| `examples/heat_generator_series.json` | **NEU** |

---

## 10. Implementierungsreihenfolge

1. Typen (`types/index.ts`)
2. Buffer-Engine-Erweiterungen (`bufferStorage.ts`)
3. Hydraulik-Solver (`hydraulics.ts`)
4. Simulations-Engine (`simulation.ts`)
5. Neue Node-Komponenten (`HeatGeneratorNode.tsx`, `FlowBypassNode.tsx`)
6. Buffer-Node-Umbau (`BufferSourceNode.tsx`)
7. Properties-Panel (`PropertiesPanel.tsx`)
8. Toolbar + App-Registrierung
9. Charts-Erweiterung
10. Beispieldateien + Tests
