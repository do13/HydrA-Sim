/**
 * Snapshots der Ventil-/Thermostat-Einstellungen.
 *
 * Ein Snapshot hält für jeden Heizkörper die **Kombination**, die den wirksamen
 * kV-Wert und die Regelcharakteristik bestimmt:
 *
 *   Thermostat-Zieltemperatur + Ventileinsatz + Ventil-kVs + Voreinstellung
 *
 * Nur diese vier Werte zusammen beschreiben den Ventilzustand: der kV-Wert gilt
 * für Altdaten ohne Ventileinsatz, mit Ventileinsatz bestimmen Typ und
 * Voreinstellung den kV-Wert in Abhängigkeit von der Regelabweichung.
 */

import type { HydraNode, KvsSnapshot, RadiatorData, ValveSettingSnapshot } from '../types';

/**
 * Aktuelle Ventil-/Thermostat-Einstellungen aller Heizkörper einsammeln.
 *
 * `valveType: ''` steht bewusst für „ohne Ventileinsatz" (Altdaten) und
 * übersteht so einen JSON-Rundlauf – ein fehlendes Feld würde beim Laden sonst
 * wieder den aktuellen Einsatz übernehmen.
 */
export function collectValveSettings(nodes: HydraNode[]): Record<string, ValveSettingSnapshot> {
  const settings: Record<string, ValveSettingSnapshot> = {};
  for (const node of nodes) {
    if (node.type !== 'radiator') continue;
    const d = node.data as RadiatorData;
    settings[node.id] = {
      kVs: d.kVs,
      targetTemp: d.targetTemp,
      valveType: d.valveType ?? '',
      valvePreset: d.valvePreset,
    };
  }
  return settings;
}

/**
 * Inhalt eines Snapshots lesen – unterstützt auch ältere Snapshots, die nur die
 * kV-Werte und getrennt davon die Voreinstellung gespeichert hatten.
 */
export function snapshotSettings(snapshot: KvsSnapshot): Record<string, Partial<ValveSettingSnapshot>> {
  if (snapshot.settings) return snapshot.settings;
  const out: Record<string, Partial<ValveSettingSnapshot>> = {};
  for (const [id, kVs] of Object.entries(snapshot.values ?? {})) out[id] = { ...out[id], kVs };
  for (const [id, valvePreset] of Object.entries(snapshot.presets ?? {})) {
    out[id] = { ...out[id], valvePreset };
  }
  return out;
}

/**
 * Einstellungen eines Snapshots auf die Heizkörper anwenden. Heizkörper ohne
 * Eintrag bleiben unverändert; unveränderte Knoten behalten ihre Referenz
 * (wichtig für React-Flow und die Render-Vermeidung).
 */
export function applyValveSettings(nodes: HydraNode[], snapshot: KvsSnapshot): HydraNode[] {
  const settings = snapshotSettings(snapshot);
  return nodes.map(node => {
    if (node.type !== 'radiator') return node;
    const s = settings[node.id];
    if (!s) return node;
    const d = node.data as RadiatorData;
    const kVs = s.kVs ?? d.kVs;
    const targetTemp = s.targetTemp ?? d.targetTemp;
    const valveType = s.valveType === undefined ? d.valveType : (s.valveType || undefined);
    const valvePreset = valveType ? (s.valvePreset ?? d.valvePreset) : undefined;
    if (kVs === d.kVs && targetTemp === d.targetTemp
      && valveType === d.valveType && valvePreset === d.valvePreset) return node;
    return { ...node, data: { ...node.data, kVs, targetTemp, valveType, valvePreset } };
  });
}
