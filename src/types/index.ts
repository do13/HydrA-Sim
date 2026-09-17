import type { Node, Edge, XYPosition } from '@xyflow/react';

// Node data types — must extend Record<string, unknown> for React Flow
export type SourceData = Record<string, unknown> & {
  label: string;
  description?: string; // optional description shown in properties panel
  supplyTemp: number; // °C
};

export type PumpData = Record<string, unknown> & {
  label: string;
  description?: string; // optional description shown in properties panel
  mode: 'constant-pressure' | 'constant-flow' | 'efficiency-curve';
  constantPressure: number; // Pa (used in constant-pressure mode)
  constantFlow: number; // m³/h (used in constant-flow mode)
  // Efficiency curve mode (high-efficiency pump characteristic)
  maxHead: number; // m (max. delivery head at Q=0, e.g. 6m)
  maxPower: number; // W (max. electrical power, e.g. 40W)
};

export type TeeData = Record<string, unknown> & {
  label: string;
  description?: string; // optional description shown in properties panel
  zetaValue?: number; // local resistance coefficient (dimensionless)
};

export type RadiatorData = Record<string, unknown> & {
  label: string;
  description?: string; // optional description shown in properties panel
  nominalPower: number; // W at 75/65/20 °C
  kVs: number; // m³/h (fully open valve)
  targetTemp: number; // °C, 12–28
  proportionalBand: number; // K, 1–5
  roomStartTemp: number; // °C
  roomHeatCapacity: number; // Wh/K
  roomHeatLoss: number; // W/K
  disabled?: boolean; // when true the radiator is bypassed in hydraulics
  externalHeatSourceIds?: string[]; // IDs of external heat sources assigned to this radiator/room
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
  length: number; // m (single; doubled internally for supply+return)
  labelOffsetX?: number; // flow-coordinate offset for draggable label
  labelOffsetY?: number;
  zetaValue?: number; // local resistance coefficient (dimensionless), e.g. for fittings
};

/** Parallel buffer storage + heat generator (replaces SourceNode in Phase 5) */
export type BufferSourceData = Record<string, unknown> & {
  label: string;
  description?: string; // optional description shown in properties panel
  // Generator
  generatorMode: 'constant' | 'on-off';
  generatorPower: number;    // W (constant output or max power in on-off mode)
  generatorMinPower: number; // W (lower modulation limit, 0 = hard on-off)
  generatorOnTemp: number;   // °C: turn ON if buffer top < this (on-off mode)
  generatorOffTemp: number;  // °C: turn OFF if buffer top > this (on-off mode)
  // Primary pump (drives heat generator → buffer)
  primaryFlow: number;       // m³/h
  // Buffer
  bufferVolume: number;      // L
  bufferLayers: number;      // number of discrete layers (default 10)
  bufferInitTemp: number;    // °C (initial uniform temperature)
  bufferHeatLoss: number;    // W/K (total loss to ambient, distributed across layers)
  turbulenceFactor: number;  // α_turb for effective diffusivity (0.01–0.05)
};

// Typed React Flow node/edge aliases
export type SourceNodeT = Node<SourceData, 'source'>;
export type PumpNodeT = Node<PumpData, 'pump'>;
export type TeeNodeT = Node<TeeData, 'tee'>;
export type RadiatorNodeT = Node<RadiatorData, 'radiator'>;
export type BufferSourceNodeT = Node<BufferSourceData, 'buffer-source'>;
export type HydraNode = SourceNodeT | PumpNodeT | TeeNodeT | RadiatorNodeT | BufferSourceNodeT;
export type PipeEdgeData = Edge<PipeData>;

export type HydraNodeKind = 'source' | 'pump' | 'tee' | 'radiator' | 'buffer-source';

export interface GlobalParams {
  outsideTemp: number; // °C
  simDuration: number; // seconds
  timeStep: number; // seconds
  valveActuatorTime: number; // seconds for full valve travel (0 = instant)
  // kVs auto-calculation constraints
  kvsMaxDpRadiator: number; // Pa – max valve+pipe ΔP at design point (prevents too-small kVs)
  kvsMaxFlowRadiator: number; // m³/h – max flow at 100% open (prevents too-large kVs)
  kvsMinSpread: number; // K – min supply-return spread at 100% open (prevents too-large kVs)
  externalHeatSources: ExternalHeatSource[]; // List of external heat sources
}

let _idCounter = Date.now();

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
          mode: 'efficiency-curve',
          constantPressure: 5000,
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
          targetTemp: 20,
          proportionalBand: 2,
          roomStartTemp: 15,
          roomHeatCapacity: 50,
          roomHeatLoss: 100,
          externalHeatSourceIds: [],
        },
      };
    case 'buffer-source':
      return {
        id, type: 'buffer-source' as const, position,
        data: {
          label: 'Pufferspeicher',
          generatorMode: 'on-off',
          generatorPower: 8000,
          generatorMinPower: 2000,
          generatorOnTemp: 55,
          generatorOffTemp: 65,
          primaryFlow: 0.6,
          bufferVolume: 300,
          bufferLayers: 10,
          bufferInitTemp: 40,
          bufferHeatLoss: 5,
          turbulenceFactor: 0.02,
        },
      };
  }
}
