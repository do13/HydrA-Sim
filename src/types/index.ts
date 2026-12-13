import type { Node, Edge, XYPosition } from '@xyflow/react';

// Node data types — must extend Record<string, unknown> for React Flow
export type SourceData = Record<string, unknown> & {
  label: string;
  description?: string; // optional description shown in properties panel
  supplyTemp: number; // °C
};

/**
 * Punkt einer Pumpenkennlinie (Herstellerangabe): Förderhöhe bei Volumenstrom.
 * Zwischen den Punkten wird linear interpoliert.
 */
export type PumpCurvePoint = {
  /** Volumenstrom [m³/h]. */
  flowM3h: number;
  /** Förderhöhe / Restförderhöhe [Pa]. */
  headPa: number;
};

export type PumpData = Record<string, unknown> & {
  label: string;
  description?: string;
  mode: 'constant-pressure' | 'constant-flow' | 'proportional-pressure' | 'efficiency-curve';
  constantPressure: number; // Pa
  constantFlow: number;     // m³/h (also used as design flow for proportional-pressure)
  // Physical pump characteristic – quadratic curve + power limit
  maxHead: number;          // m (max head at Q=0; setpoint for proportional-pressure)
  maxPower: number;         // W (max electrical power)
  applyCurveLimit?: boolean; // when true, curve limits constant modes as an envelope
  /**
   * Herstellerkennlinie (≥ 2 Punkte). Ersetzt die Näherung aus `maxHead`/`maxPower`
   * – sowohl als Betriebsart „Kennlinie" als auch als Begrenzung.
   */
  curvePoints?: PumpCurvePoint[];
};

export type TeeData = Record<string, unknown> & {
  label: string;
  description?: string; // optional description shown in properties panel
  zetaValue?: number; // local resistance coefficient (dimensionless)
  /** Active pressure-loss model. Defaults to 'zeta' when absent. */
  pressureLossMode?: 'zeta' | 'kvs' | 'static';
  /** kVs value [m³/h] used in 'kvs' mode. */
  kvsJunction?: number;
  /** Constant pressure loss [Pa] used in 'static' mode. */
  staticPressureLossPa?: number;
  /** Inner pipe diameter at the junction [mm], used for ζ-based pressure loss. Default 20 mm. */
  pipeInnerDiameterMm?: number;
};

/**
 * Eingebaute Abgleich-Armatur (Rücklaufverschraubung oder Strangregulierventil):
 * Typ aus `utils/fittings.ts` und Einstellung in Umdrehungen.
 */
export interface FittingSetting {
  type: string;
  /** Umdrehungen ab geschlossen; fehlt = voll offen. */
  setting?: number;
}

/** Heizkörper nach Bauart: Hersteller, Typ (z. B. '22'), Bauhöhe und Baulänge. */
export interface RadiatorCatalogSelection {
  maker: string;
  type: string;
  heightMm: number;
  lengthMm: number;
}

export type RadiatorData = Record<string, unknown> & {
  label: string;
  description?: string; // optional description shown in properties panel
  nominalPower: number; // W at 75/65/20 °C
  /**
   * kV-Wert [m³/h] des Ventils bei voller Öffnung.
   * Gilt nur, solange **kein** Ventileinsatz gewählt ist (Altdaten) – dann wird
   * er wie bisher mit dem linearen Hub verrechnet. Mit `valveType` ergibt sich
   * der wirksame kV-Wert ausschließlich aus der Ventileinsatzkennlinie
   * (Voreinstellung + Regelabweichung), siehe `utils/valveInserts.ts`.
   */
  kVs: number;
  /** Ventileinsatz-Typ, z. B. 'OventropAV9' (siehe `VALVE_INSERTS`). */
  valveType?: string;
  /** Voreinstellung des Ventileinsatzes (1..presetCount; stufenlose Einsätze auch Zwischenwerte). */
  valvePreset?: number;
  /**
   * Stufenloser Einsatz (Verteiler mit Durchflussmesser): ausgelegter, am
   * Durchflussmesser einzustellender Volumenstrom [l/min]. Nur Anzeige – die
   * Hydraulik rechnet mit der Stellung `valvePreset`.
   */
  valveFlowSettingLpm?: number;
  exponent?: number; // EN 442 exponent, default 1.3
  /**
   * Auswahl aus einer Herstellertabelle (`utils/radiatorCatalog.ts`). Ist sie
   * gesetzt, sind `nominalPower` und `exponent` daraus abgeleitet (das
   * Eigenschaftenfeld schreibt beide mit); fehlt sie, gelten die direkt
   * eingegebenen Werte.
   */
  catalog?: RadiatorCatalogSelection;
  /**
   * Bauart und Maße als Text (z. B. „Typ 22, 600 × 1200 mm“), wenn die
   * Leistung direkt eingegeben ist – nur zur Anzeige in Bericht und Schema.
   */
  designation?: string;
  /**
   * Rücklaufverschraubung (in Reihe zum Ventil). Ihr Widerstand geht in den
   * Reihenwiderstand des Heizkörpers ein; die Auslegung stellt sie ein, wenn
   * das Thermostatventil selbst keine Voreinstellung hat.
   */
  lockshield?: FittingSetting;
  /**
   * Raum, den die Heizfläche beheizt. Heizflächen mit demselben Namen teilen
   * sich Raumdaten und Raumtemperatur (siehe `engine/rooms.ts`); leer = eigener Raum.
   */
  room?: string;
  targetTemp: number; // °C, 12–28
  /**
   * @deprecated Durch die Ventileinsatzkennlinie ersetzt. Wird nur noch für
   * Altdaten ohne `valveType` ausgewertet (linearer Hub).
   */
  proportionalBand?: number; // K, 1–5
  roomStartTemp: number; // °C
  roomHeatCapacity: number; // Wh/K
  roomHeatLoss: number; // W/K
  disabled?: boolean; // when true the radiator is bypassed in hydraulics
  externalHeatSourceIds?: string[]; // IDs of external heat sources assigned to this radiator/room

  // ── Art der Heizfläche ──────────────────────────────────────────────────
  /**
   * Heizfläche: Heizkörper (EN 442, Standard) oder Fußbodenheizung
   * (EN 1264, Estrich als Wärmespeicher, siehe `engine/floorHeating.ts`).
   */
  emitterType?: EmitterType;
  /**
   * Fußbodenheizung: Bauart.
   * - `wet`    – Nassestrich (Bauart A): Rohr unten im Estrich, ~45 mm Überdeckung (Standard)
   * - `milled` – Fräsystem: nachträglich in den Bestandsestrich gefräst, Rohr dicht
   *   unter der Oberfläche; der Estrich darunter wirkt als angekoppelter Speicher
   */
  floorSystem?: FloorSystem;
  /** Fräsystem: Überdeckung über Rohroberkante [mm] (Verguss + Ausgleichsmasse, ohne Oberbelag). */
  pipeCoverMm?: number;
  /** Fußbodenheizung: beheizte Fläche [m²]. */
  floorArea?: number;
  /** Fußbodenheizung: Verlegeabstand [cm]. */
  pipeSpacingCm?: number;
  /** Fußbodenheizung: Wärmeleitwiderstand Bodenbelag R_λB [m²K/W]. */
  floorCoveringR?: number;
  /** Fußbodenheizung: Estrichdicke [cm] (Wärmespeicher). */
  screedThicknessCm?: number;
  /** Fußbodenheizung: Starttemperatur des Estrichs [°C] (Standard: Raum-Starttemperatur). */
  screedStartTemp?: number;
  /**
   * Fußbodenheizung: Rohrlänge des Heizkreises [m] (Vor- und Rücklauf,
   * inkl. Anbindung). Fehlt der Wert, gilt Fläche / Verlegeabstand + 10 m.
   */
  loopLengthM?: number;
  /** Fußbodenheizung: Rohr-Innendurchmesser [mm] (Standard 12 mm = 16 × 2). */
  loopInnerDiameterMm?: number;

  /**
   * Rücklauf-Fußbodenheizung im **selben Raum** (nur bei Heizkörpern): Das
   * Rücklaufwasser des Heizkörpers durchströmt anschließend diese Fläche.
   * Der Volumenstrom ist für beide gleich; geregelt wird über das
   * Heizkörperventil, optional zusätzlich über einen RTB.
   */
  returnFloor?: ReturnFloorData;

  // ── Regelung ─────────────────────────────────────────────────────────────
  /**
   * Regelung des Ventils:
   * - `thermostat` – Thermostatkopf, proportional (Standard, bisheriges Verhalten)
   * - `on-off`     – Raumthermostat mit thermischem Stellantrieb (auf/zu, Hysterese)
   * - `open`       – ungeregelt, Ventil dauerhaft offen (Selbstregeleffekt)
   */
  valveControl?: ValveControl;
  /** Raumthermostat (on-off): Schaltdifferenz [K], Standard 0,5 K. */
  thermostatHysteresisK?: number;
  /** Raumthermostat (on-off): Laufzeit des Stellantriebs zu ↔ auf [s], Standard 180 s. */
  actuatorRunTime?: number;
};

export type EmitterType = 'radiator' | 'floor';

/** Kenndaten einer Fußbodenheizfläche (gemeinsame Felder, siehe `RadiatorData`). */
export type FloorFields = {
  floorSystem?: FloorSystem;
  pipeCoverMm?: number;
  floorArea?: number;
  pipeSpacingCm?: number;
  floorCoveringR?: number;
  screedThicknessCm?: number;
  screedStartTemp?: number;
  loopLengthM?: number;
  loopInnerDiameterMm?: number;
};

/** Rücklauf-Fußbodenheizung hinter einem Heizkörper (gleicher Raum). */
export type ReturnFloorData = FloorFields & {
  /** Rücklauftemperaturbegrenzer (RTB) am Austritt der Fußbodenheizung. */
  rtb?: RtbData;
};

/**
 * Rücklauftemperaturbegrenzer: Thermostatventil, das auf die Rücklauftemperatur
 * der Fläche reagiert (proportional). Offen unterhalb `setpoint − pBand/2`,
 * zu oberhalb `setpoint + pBand/2`.
 */
export type RtbData = {
  enabled: boolean;
  /** Begrenzungstemperatur [°C]. */
  setpoint: number;
  /** Proportionalbereich [K]. */
  pBandK: number;
  /** kVs des RTB-Ventils (voll offen) [m³/h]. */
  kvs: number;
  /** Trägheit des Fühlers [s] (0 = sofort). */
  sensorTimeS: number;
};
export type FloorSystem = 'wet' | 'milled';
export type ValveControl = 'thermostat' | 'on-off' | 'open';

/**
 * Mischerkreis: 3-Wege-Mischventil + eigene Kreispumpe (Beimischschaltung).
 *
 * Primärseitig (Eingang) wirkt er wie ein Verbraucher, der nur so viel heißes
 * Vorlaufwasser zieht, wie zum Erreichen der Soll-Vorlauftemperatur nötig ist;
 * der Rest des Sekundärstroms wird aus dem eigenen Rücklauf beigemischt.
 * Sekundärseitig (Ausgang) treibt die Mischerpumpe den angeschlossenen Kreis.
 */
export type MixerData = Record<string, unknown> & {
  label: string;
  description?: string;
  /** Soll-Vorlauftemperatur des gemischten Kreises [°C]. */
  targetTemp: number;
  /** kVs des Mischventils (primärseitiger Durchgang, voll geöffnet) [m³/h]. */
  valveKvs: number;
  /** Laufzeit des Mischer-Stellmotors 0 → 100 % [s] (0 = ideal, sofort). */
  actuatorTime: number;
  /** Betriebsart der Mischerkreispumpe. */
  pumpMode: 'constant-pressure' | 'proportional-pressure' | 'constant-flow';
  /** Förderdruck (konstant) [Pa]. */
  pumpPressure: number;
  /** Max. Förderhöhe (Proportionaldruck) [m]. */
  pumpMaxHead: number;
  /** Volumenstrom (konstant) bzw. Auslegungsvolumenstrom (Proportionaldruck) [m³/h]. */
  pumpFlow: number;
};

/** Time interval for external heat input [seconds] */
export type ExternalHeatEntry = {
  startTime: number; // seconds
  endTime: number;   // seconds (exclusive)
  powerW: number;    // W
};

/** External heat source: list of time intervals with defined power output */
export type ExternalHeatSource = {
  id: string;
  label: string;
  entries: ExternalHeatEntry[];
};

export type PipeData = Record<string, unknown> & {
  innerDiameter: number; // mm
  length: number; // m (single rail; `both` edges are doubled internally for supply+return)
  labelOffsetX?: number; // flow-coordinate offset for draggable label
  labelOffsetY?: number;
  zetaValue?: number; // local resistance coefficient (dimensionless), e.g. for fittings
  /** Strangregulierventil in dieser Leitung (einmal, auch bei VL+RL-Linien). */
  balancingValve?: FittingSetting;
  /**
   * Fluid rail of this pipe. Derived from the connected handle IDs, only set as an
   * explicit override. `both` (default) = single-line representation of VL + RL.
   */
  rail?: PipeRail;
};

/** Fluid rail of a pipe edge. `both` = VL and RL drawn as one line (legacy). */
export type PipeRail = 'vl' | 'rl' | 'both';

// ── Phase 13: New types ──────────────────────────────────────────────────────

/** Lockout period for heat generator (no power output during this time) */
export type LockoutPeriod = {
  startTime: number; // seconds
  endTime: number;   // seconds
};

/**
 * Abtauvorgang des Wärmeerzeugers (z. B. Luft-Wasser-Wärmepumpe).
 *
 * Ablauf ab `startTime`:
 *  1. `pauseBefore` Sekunden Pause – Umwälzpumpe läuft weiter, Leistung = 0
 *  2. `extractDuration` Sekunden Wärme**entzug** aus dem Umlaufwasser
 *     (`extractPowerW` wird als negative Erzeugerleistung eingesetzt, dadurch
 *     wird der Erzeuger-Vorlauf kälter als der Rücklauf); während dieser Phase
 *     wird der Sollwert der Erzeugerpumpe um `pumpBoostPercent` % angehoben
 *  3. `pauseAfter` Sekunden Pause – Umwälzpumpe läuft weiter, Leistung = 0
 */
export type DefrostEvent = {
  id: string;
  startTime: number;        // s – Beginn des Abtauvorgangs
  pauseBefore: number;      // s – Pumpe an, Leistung 0
  extractPowerW: number;    // W – Entzug aus dem Umlaufwasser (positiv angegeben)
  extractDuration: number;  // s – Dauer des Entzugs
  pauseAfter: number;       // s – Pumpe an, Leistung 0
  pumpBoostPercent: number; // % – Anhebung des Pumpen-Sollwerts während des Entzugs
};

/** Temperature sensor reference for generator control */
export type GeneratorSensor =
  | { type: 'buffer-layer'; layerIndex: number }   // 0 = bottom, N-1 = top
  | { type: 'node'; nodeId: string }               // return temperature (RL) at a network node
  | { type: 'node-supply'; nodeId: string };       // supply temperature (VL) at a network node

/** Standalone heat generator node (decoupled from buffer) */
export type HeatGeneratorData = Record<string, unknown> & {
  label: string;
  description?: string;
  mode: 'variable' | 'on-off' | 'constant';
  maxPower: number;         // W
  minPower: number;         // W (lower modulation limit; 0 = hard on/off)
  // Variable mode: integral controller to target temperature
  targetTemp: number;       // °C
  /**
   * @deprecated Der P-Anteil entfällt – die Regelung ist ein reiner I-Regler.
   * Das Feld bleibt nur für ältere Dateien erhalten und wird nicht mehr benutzt.
   */
  proportionalBand?: number;
  integralTime: number;     // s (Integralzeit Ti)
  sensor: GeneratorSensor;
  // On-off mode
  onTemp: number;           // °C (turn on when sensor < onTemp)
  offTemp: number;          // °C (turn off when sensor > offTemp)
  // Primary pump
  pumpMode: 'proportional' | 'constant' | 'constant-pressure' | 'proportional-pressure' | 'follow-secondary';
  pumpMinFlow: number;         // m³/h (at minPower, proportional mode)
  pumpMaxFlow: number;         // m³/h (at maxPower, proportional mode; design flow for prop-pressure)
  pumpConstantFlow: number;    // m³/h (constant mode)
  pumpConstantPressure?: number; // Pa (constant-pressure mode; defaults to pumpMaxHead×10000)
  pumpMaxHead?: number;        // m (max head for pressure modes and envelope)
  pumpMaxPower?: number;       // W (max power for envelope)
  pumpApplyCurveLimit?: boolean; // envelope on/off
  /** Herstellerkennlinie der Erzeugerpumpe (≥ 2 Punkte), ersetzt `pumpMaxHead`/`pumpMaxPower`. */
  pumpCurvePoints?: PumpCurvePoint[];
  lockoutPeriods: LockoutPeriod[];
  /**
   * Mindestvolumenstrom der Erzeugerpumpe in m³/h (0 = aus).
   * Unterschreitet der tatsächliche Durchfluss diesen Wert, geht die Leistung
   * des Erzeugers auf 0 – sonst liefe der Temperaturhub ΔT = P/(ṁ·cp) bei
   * ṁ→0 gegen unendlich (z. B. wenn alle Thermostate geschlossen sind).
   */
  minFlowM3h?: number;
  /** Abtauvorgänge (optional, z. B. für Luft-Wasser-Wärmepumpen). */
  defrostEvents?: DefrostEvent[];
  /**
   * Schrittbegrenzung des I-Reglers (Slew Rate): Die Leistung darf sich –
   * unabhängig von der Höhe des Regelfehlers – höchstens um diesen Anteil von
   * `maxPower` je 60 s ändern [%/min]. 0 = Begrenzung aus.
   *
   * Fehlt das Feld (ältere Projektdateien), gilt `DEFAULT_MAX_POWER_STEP_PERCENT_PER_MIN`.
   */
  maxPowerStepPercentPerMin?: number;
};

/** Buffer storage node (topology: 4-port parallel or 2-port series-return) */
export type BufferData = Record<string, unknown> & {
  label: string;
  description?: string;
  topology: 'parallel' | 'series-return';
  bufferVolume: number;    // L
  bufferLayers: number;
  bufferInitTemp: number;  // °C
  bufferHeatLoss: number;  // W/K
  turbulenceFactor: number;
};

/** Minimum-flow bypass valve (Überströmventil) */
export type FlowBypassData = Record<string, unknown> & {
  label: string;
  description?: string;
  minFlow: number;          // m³/h – opens when circuit flow drops below this
  kVs: number;              // m³/h – valve flow coefficient at fully open
  proportionalBand: number; // m³/h – proportional zone below minFlow
};

// Typed React Flow node/edge aliases
export type SourceNodeT       = Node<SourceData,        'source'>;
export type PumpNodeT         = Node<PumpData,           'pump'>;
export type TeeNodeT          = Node<TeeData,            'tee'>;
export type RadiatorNodeT     = Node<RadiatorData,       'radiator'>;
export type HeatGeneratorNodeT = Node<HeatGeneratorData, 'heat-generator'>;
export type BufferNodeT        = Node<BufferData,        'buffer'>;
export type FlowBypassNodeT    = Node<FlowBypassData,    'flow-bypass'>;
export type MixerNodeT         = Node<MixerData,         'mixer'>;

export type HydraNode = SourceNodeT | PumpNodeT | TeeNodeT | RadiatorNodeT
                      | HeatGeneratorNodeT | BufferNodeT | FlowBypassNodeT | MixerNodeT;
export type PipeEdgeData = Edge<PipeData>;

export type HydraNodeKind = 'source' | 'pump' | 'tee' | 'radiator'
                           | 'heat-generator' | 'buffer' | 'flow-bypass' | 'mixer'
                           | 'floor-heating';

/**
 * Ventil-/Thermostat-Einstellung eines Heizkörpers.
 *
 * Beschreibt die **Kombination**, die zusammen den wirksamen kV-Wert und die
 * Regelcharakteristik bestimmt: Thermostat-Zieltemperatur, Ventileinsatz,
 * kV-Wert (Altdaten ohne Ventileinsatz) und Voreinstellung.
 */
export type ValveSettingSnapshot = {
  /** kV-Wert [m³/h] des Ventils (gilt, solange kein Ventileinsatz gewählt ist). */
  kVs: number;
  /** Thermostat-Zieltemperatur [°C]. */
  targetTemp: number;
  /** Ventileinsatz-Typ, z. B. 'OventropAV9'. */
  valveType?: string;
  /** Voreinstellung des Ventileinsatzes (1..presetCount). */
  valvePreset?: number;
};

/** Benannter Satz von Ventil-/Thermostat-Einstellungen aller Heizkörper. */
export type KvsSnapshot = {
  id: string;
  name: string;
  /** Einstellungen je Heizkörper: nodeId → Einstellung. */
  settings?: Record<string, ValveSettingSnapshot>;
  /** @deprecated Alte Snapshots speicherten nur kVs … */
  values?: Record<string, number>;
  /** @deprecated … und die Voreinstellung getrennt. */
  presets?: Record<string, number>;
};

export interface GlobalParams {
  outsideTemp: number; // °C
  simDuration: number; // seconds
  timeStep: number; // seconds
  valveActuatorTime: number; // seconds for full valve travel (0 = instant)
  designSupplyTemp: number; // °C – target VL temperature used for static hydraulic display (no heat source)
  // kVs auto-calculation constraints
  kvsMaxDpRadiator: number; // Pa
  kvsMaxFlowRadiator: number; // m³/h
  kvsMinSpread: number; // K
  /** Mindestspreizung für Fußbodenheizkreise bei der Auslegung [K] (Standard 5 K). */
  kvsMinSpreadFloor?: number;
  /**
   * Auslegungsspreizung [K] (optional): Jede geregelte Heizfläche
   * (Thermostatkopf, Stellantrieb) wird mindestens auf den Volumenstrom
   * Wärmebedarf / (ρ·c·σ) ausgelegt – üblich bei Wärmepumpen (z. B. 4 … 5 K).
   * Dauerhaft offene Ventile und ohne Angabe: Volumenstrom, der den
   * Wärmebedarf liefert (Spreizung ergibt sich aus der Heizfläche).
   */
  designSpreadK?: number;
  /**
   * Regelabweichung (T_Soll − T_Raum), für die die Ventilvoreinstellung
   * ausgelegt wird [K]. Entspricht der bleibenden Regelabweichung im
   * stationären Zustand. Standard 2 K.
   */
  kvsDesignDeviationK?: number;
  externalHeatSources: ExternalHeatSource[];
  kvsSnapshots?: KvsSnapshot[];
  /** Angaben für den gedruckten Abgleich-Nachweis. */
  reportMeta?: ReportMeta;
}

/** Kopfdaten und Optionen des Druckberichts (werden mit dem Projekt gespeichert). */
export interface ReportMeta {
  /** Objekt / Adresse */
  object?: string;
  /** Bearbeiter / Fachbetrieb */
  author?: string;
  /** Freitext-Bemerkungen */
  notes?: string;
  /** Herkunft der Raumheizlast (Zeile „Grundlage“). Nicht gesetzt: Standardtext zur vereinfachten Heizlast. */
  heatLoadBasis?: string;
  /** Hinweis unter den Unterschriften. Nicht gesetzt: Standardhinweis zum VdZ-Formular. */
  footerNote?: string;
  /** Hydraulikschema mitdrucken (Standard: ja). */
  includeSchematic?: boolean;
  /** Simulationsergebnisse mitdrucken, wenn eine Simulation vorliegt (Standard: ja). */
  includeSimulation?: boolean;
}

let _idCounter = Date.now();

/** Neuer Abtauvorgang mit praxistauglichen Voreinstellungen. */
export function createDefrostEvent(startTime = 0): DefrostEvent {
  return {
    id: `defrost-${++_idCounter}`,
    startTime,
    pauseBefore: 60,
    extractPowerW: 3000,
    extractDuration: 300,
    pauseAfter: 60,
    pumpBoostPercent: 20,
  };
}

export function createDefaultNode(kind: HydraNodeKind, position: XYPosition): HydraNode {
  const id = `${kind}-${++_idCounter}`;
  switch (kind) {
    case 'source':
      return { id, type: 'source' as const, position, data: { label: 'Wärmequelle', supplyTemp: 70 } };
    case 'pump':
      return {
        id, type: 'pump' as const, position,
        data: {
          label: 'Pumpe',
          mode: 'constant-pressure',
          constantPressure: 15000,
          constantFlow: 0.5,
          maxHead: 6, // m (e.g., high-efficiency pump: 6m at Q=0)
          maxPower: 40, // W (e.g., high-efficiency pump: 40W max)
        },
      };
    case 'tee':
      return { id, type: 'tee' as const, position, data: { label: 'Junction' } };
    case 'radiator':
      return {
        id, type: 'radiator' as const, position,
        data: {
          label: 'Heizkörper',
          nominalPower: 1500,
          kVs: 0.4,
          targetTemp: 21,
          proportionalBand: 2,
          roomStartTemp: 20,
          roomHeatCapacity: 50,
          roomHeatLoss: 50,
          externalHeatSourceIds: [],
        },
      };
    case 'floor-heating':
      // Fußbodenheizung: Verbraucher vom Typ `radiator` mit `emitterType: 'floor'`
      return {
        id: `floor-${_idCounter}`, type: 'radiator' as const, position,
        data: {
          label: 'Fußbodenheizung',
          emitterType: 'floor',
          nominalPower: 0,
          kVs: 0.6,
          targetTemp: 21,
          roomStartTemp: 20,
          roomHeatCapacity: 50,
          roomHeatLoss: 35,
          floorArea: 15,
          pipeSpacingCm: 15,
          floorCoveringR: 0.05,
          screedThicknessCm: 6.5,
          loopInnerDiameterMm: 12,
          valveControl: 'on-off',
          thermostatHysteresisK: 0.5,
          actuatorRunTime: 180,
          externalHeatSourceIds: [],
        } as RadiatorData,
      };
    case 'mixer':
      return {
        id, type: 'mixer' as const, position,
        data: {
          label: 'Mischerkreis',
          targetTemp: 35,
          valveKvs: 2.5,
          actuatorTime: 120,
          pumpMode: 'constant-pressure',
          pumpPressure: 20000,
          pumpMaxHead: 4,
          pumpFlow: 0.6,
        } as MixerData,
      };
    case 'heat-generator':
      return {
        id, type: 'heat-generator' as const, position,
        data: {
          label: 'Wärmeerzeuger',
          mode: 'variable',
          maxPower: 8000,
          minPower: 2000,
          targetTemp: 55,
          integralTime: 1000,
          // Startauswahl: der Erzeuger regelt seine eigene Vorlauftemperatur
          sensor: { type: 'node-supply', nodeId: id },
          onTemp: 55,
          offTemp: 65,
          pumpMode: 'constant-pressure',
          pumpMinFlow: 0.3,
          pumpMaxFlow: 1.0,
          pumpConstantFlow: 0.6,
          pumpConstantPressure: 15000,
          pumpMaxPower: 70,
          pumpMaxHead: 8,
          pumpApplyCurveLimit: true,
          minFlowM3h: 0.1,
          maxPowerStepPercentPerMin: 25,
          lockoutPeriods: [],
          defrostEvents: [],
        } as HeatGeneratorData,
      };
    case 'buffer':
      return {
        id, type: 'buffer' as const, position,
        data: {
          label: 'Pufferspeicher',
          topology: 'parallel',
          bufferVolume: 100,
          bufferLayers: 10,
          bufferInitTemp: 35,
          bufferHeatLoss: 2,
          turbulenceFactor: 0.02,
        } as BufferData,
      };
    case 'flow-bypass':
      return {
        id, type: 'flow-bypass' as const, position,
        data: {
          label: 'Überströmventil',
          minFlow: 0.3,
          kVs: 1.0,
          proportionalBand: 0.1,
        } as FlowBypassData,
      };
  }
}
