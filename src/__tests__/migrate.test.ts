import { describe, it, expect } from 'vitest';
import { migrateNetwork } from '../utils/migrate';
import { canonicalValveInsertId, getValveInsert, DEFAULT_VALVE_INSERT_ID } from '../utils/valveInserts';
import type { NetworkExport } from '../utils/export';
import type { HydraNode, RadiatorData } from '../types';

describe('Frühere Ventileinsatz-IDs', () => {
  it('löst AV9 auf OventropAV9 auf', () => {
    expect(canonicalValveInsertId('AV9')).toBe('OventropAV9');
    expect(getValveInsert('AV9')).toBe(getValveInsert(DEFAULT_VALVE_INSERT_ID));
  });

  it('lässt aktuelle und leere IDs unverändert', () => {
    expect(canonicalValveInsertId('DanfossRAN')).toBe('DanfossRAN');
    expect(canonicalValveInsertId(undefined)).toBeUndefined();
    expect(canonicalValveInsertId('')).toBe('');
  });
});

describe('migrateNetwork', () => {
  const radiator = (id: string, valveType?: string): HydraNode => ({
    id, type: 'radiator', position: { x: 0, y: 0 },
    data: {
      label: id, nominalPower: 1000, kVs: 0.5, targetTemp: 20, roomStartTemp: 20,
      roomHeatCapacity: 1000, roomHeatLoss: 50, valveType, valvePreset: 5,
    } as RadiatorData,
  } as HydraNode);

  const net: NetworkExport = {
    version: 1,
    nodes: [radiator('r1', 'AV9'), radiator('r2', 'DanfossRAN'), radiator('r3')],
    edges: [],
    globalParams: {
      outsideTemp: -10,
      kvsSnapshots: [{
        id: 's1', name: 'alt',
        settings: { r1: { kVs: 0.5, targetTemp: 20, valveType: 'AV9', valvePreset: 5 } },
      }],
    } as unknown as NetworkExport['globalParams'],
  };

  it('schreibt alte IDs in Heizkörpern und Snapshots um', () => {
    const m = migrateNetwork(net);
    const types = m.nodes.map(n => (n.data as RadiatorData).valveType);
    expect(types).toEqual(['OventropAV9', 'DanfossRAN', undefined]);
    expect(m.globalParams.kvsSnapshots![0].settings!.r1.valveType).toBe('OventropAV9');
  });

  it('ändert die Eingabe nicht und behält unveränderte Knoten bei', () => {
    const m = migrateNetwork(net);
    expect((net.nodes[0].data as RadiatorData).valveType).toBe('AV9');
    expect(m.nodes[1]).toBe(net.nodes[1]);
  });
});
