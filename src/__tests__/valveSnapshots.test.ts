import { describe, it, expect } from 'vitest';
import { applyValveSettings, collectValveSettings, snapshotSettings } from '../utils/valveSnapshots';
import { createDefaultNode, type HydraNode, type KvsSnapshot, type RadiatorData } from '../types';

function radiatorNode(id: string, data: Partial<RadiatorData> = {}): HydraNode {
  const node = createDefaultNode('radiator', { x: 0, y: 0 });
  node.id = id;
  Object.assign(node.data, data);
  return node;
}

const snapshotOf = (nodes: HydraNode[], name = 'Test'): KvsSnapshot => ({
  id: 's1', name, settings: collectValveSettings(nodes),
});

describe('Ventil-Snapshots', () => {
  it('speichert die Kombination aus Zieltemperatur, Ventileinsatz, kVs und Voreinstellung', () => {
    const node = radiatorNode('rad0', {
      kVs: 0.4, targetTemp: 21, valveType: 'AV9', valvePreset: 6,
    });
    const settings = collectValveSettings([node]);
    expect(settings.rad0).toEqual({ kVs: 0.4, targetTemp: 21, valveType: 'AV9', valvePreset: 6 });
  });

  it('merkt sich „ohne Ventileinsatz" (Altdaten) als leeren Typ', () => {
    // Ein fehlendes Feld würde beim Laden wieder den aktuellen Einsatz übernehmen,
    // deshalb steht '' ausdrücklich für „ohne Einsatz".
    const node = radiatorNode('rad0', { valveType: undefined, valvePreset: undefined, kVs: 0.3 });
    expect(collectValveSettings([node]).rad0).toEqual({
      kVs: 0.3, targetTemp: 21, valveType: '', valvePreset: undefined,
    });
  });

  it('stellt alle vier Werte wieder her', () => {
    const source = radiatorNode('rad0', { kVs: 0.4, targetTemp: 21, valveType: 'AV9', valvePreset: 6 });
    const snapshot = snapshotOf([source]);

    // Zustand verändern …
    const changed = [radiatorNode('rad0', { kVs: 0.9, targetTemp: 24, valveType: 'AV9', valvePreset: 2 })];
    // … und Snapshot anwenden
    const restored = applyValveSettings(changed, snapshot);
    const d = restored[0].data as RadiatorData;
    expect(d.kVs).toBe(0.4);
    expect(d.targetTemp).toBe(21);
    expect(d.valveType).toBe('AV9');
    expect(d.valvePreset).toBe(6);
  });

  it('setzt einen Wechsel zurück auf Altdaten (kein Ventileinsatz)', () => {
    const snapshot = snapshotOf([radiatorNode('rad0', { kVs: 0.4, valveType: undefined, valvePreset: undefined })]);
    const withInsert = [radiatorNode('rad0', { valveType: 'AV9', valvePreset: 6 })];
    const restored = applyValveSettings(withInsert, snapshot);
    const d = restored[0].data as RadiatorData;
    expect(d.valveType).toBeUndefined();
    expect(d.valvePreset).toBeUndefined();
  });

  it('übersteht einen JSON-Rundlauf (Share-Link, Datei)', () => {
    const nodes = [
      radiatorNode('rad0', { kVs: 0.4, targetTemp: 21, valveType: 'AV9', valvePreset: 6 }),
      radiatorNode('rad1', { kVs: 0.3, targetTemp: 19, valveType: undefined, valvePreset: undefined }),
    ];
    const snapshot = JSON.parse(JSON.stringify(snapshotOf(nodes))) as KvsSnapshot;
    const changed = [
      radiatorNode('rad0', { kVs: 1, targetTemp: 25, valveType: undefined, valvePreset: undefined }),
      radiatorNode('rad1', { kVs: 1, targetTemp: 25, valveType: 'AV9', valvePreset: 9 }),
    ];
    const restored = applyValveSettings(changed, snapshot).map(n => n.data as RadiatorData);
    expect([restored[0].kVs, restored[0].targetTemp, restored[0].valveType, restored[0].valvePreset])
      .toEqual([0.4, 21, 'AV9', 6]);
    expect([restored[1].kVs, restored[1].targetTemp, restored[1].valveType, restored[1].valvePreset])
      .toEqual([0.3, 19, undefined, undefined]);
  });

  it('lässt Heizkörper ohne Eintrag und andere Knoten unberührt', () => {
    const pump = createDefaultNode('pump', { x: 0, y: 0 });
    const rad = radiatorNode('rad1', { kVs: 0.7, targetTemp: 21 });
    const nodes = [pump, rad];
    const snapshot = snapshotOf([radiatorNode('rad0', { kVs: 0.4 })]);
    const out = applyValveSettings(nodes, snapshot);
    expect(out[0]).toBe(pump);   // Referenz bleibt erhalten
    expect(out[1]).toBe(rad);
  });

  it('liest alte Snapshots (nur kV-Werte und getrennte Voreinstellung)', () => {
    const legacy: KvsSnapshot = {
      id: 'alt', name: 'Alt', values: { rad0: 0.42 }, presets: { rad0: 7 },
    };
    expect(snapshotSettings(legacy)).toEqual({ rad0: { kVs: 0.42, valvePreset: 7 } });

    const applied = applyValveSettings(
      [radiatorNode('rad0', { kVs: 0.1, targetTemp: 21, valveType: 'AV9', valvePreset: 1 })],
      legacy,
    );
    const d = applied[0].data as RadiatorData;
    expect(d.kVs).toBe(0.42);
    expect(d.valvePreset).toBe(7);
    expect(d.targetTemp).toBe(21); // Zieltemperatur war nicht Teil des alten Formats
  });
});
