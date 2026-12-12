/**
 * Migration geladener Netze (JSON-Import, Beispielprojekt, Share-Link, lokal
 * gespeicherte Version) auf den aktuellen Datenstand.
 *
 * Derzeit: frühere Ventileinsatz-IDs (z. B. `AV9` → `OventropAV9`) in
 * Heizkörpern und Ventil-Snapshots auf die aktuelle ID umschreiben. Die Engine
 * löst die alten IDs zwar ebenfalls auf (`getValveInsert`), die Auswahlfelder
 * der Oberfläche kennen aber nur die aktuellen IDs.
 */

import type { HydraNode, KvsSnapshot, RadiatorData } from '../types';
import type { NetworkExport } from './export';
import { canonicalValveInsertId } from './valveInserts';

function migrateNodes(nodes: HydraNode[]): HydraNode[] {
  return nodes.map(node => {
    if (node.type !== 'radiator') return node;
    const d = node.data as RadiatorData;
    const valveType = canonicalValveInsertId(d.valveType);
    if (valveType === d.valveType) return node;
    return { ...node, data: { ...d, valveType } } as HydraNode;
  });
}

function migrateSnapshot(snapshot: KvsSnapshot): KvsSnapshot {
  if (!snapshot.settings) return snapshot;
  let changed = false;
  const settings: NonNullable<KvsSnapshot['settings']> = {};
  for (const [id, s] of Object.entries(snapshot.settings)) {
    const valveType = canonicalValveInsertId(s.valveType);
    if (valveType !== s.valveType) changed = true;
    settings[id] = { ...s, valveType };
  }
  return changed ? { ...snapshot, settings } : snapshot;
}

/** Geladenes Netz auf den aktuellen Datenstand bringen (liefert eine neue Struktur, ändert die Eingabe nicht). */
export function migrateNetwork(net: NetworkExport): NetworkExport {
  const nodes = migrateNodes(net.nodes as HydraNode[]);
  const globalParams = net.globalParams && net.globalParams.kvsSnapshots
    ? { ...net.globalParams, kvsSnapshots: net.globalParams.kvsSnapshots.map(migrateSnapshot) }
    : net.globalParams;
  return { ...net, nodes, globalParams };
}
