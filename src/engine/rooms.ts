/**
 * Räume mit mehreren Heizflächen.
 *
 * Die Raumdaten (Soll- und Starttemperatur, Wärmeverlust, Wärmekapazität,
 * Fremdwärme) stehen an jeder Heizfläche. Heizflächen mit demselben
 * Raumnamen (`RadiatorData.room`, Groß-/Kleinschreibung egal) bilden einen
 * Raum: sie teilen sich diese Daten und eine gemeinsame Raumtemperatur.
 *
 * Die Oberfläche hält die Raumdaten aller Heizflächen eines Raums gleich
 * (`syncRoomFields`). Die Engine liest sie trotzdem nur von der ersten
 * Heizfläche des Raums (`lead`), damit abweichende Altdaten den Raum nicht
 * doppelt zählen.
 *
 * Heizflächen ohne Raumnamen sind – wie bisher – je ein eigener Raum.
 */
import type { HydraNode, RadiatorData } from '../types';
import { computeEquilibriumRoomTemp } from './thermodynamics';
import { radiatorHeatAtRoomTemp } from './hydraulics';
import { computeEmitterHeat } from './emitter';

/** Felder, die zum Raum gehören (für alle Heizflächen eines Raums gleich). */
export const ROOM_FIELDS = [
  'targetTemp', 'roomStartTemp', 'roomHeatCapacity', 'roomHeatLoss', 'externalHeatSourceIds',
] as const satisfies readonly (keyof RadiatorData)[];

export type RoomFields = Pick<RadiatorData, typeof ROOM_FIELDS[number]>;

export interface RoomGroup {
  /** Schlüssel: `room:<name klein>` oder die Knoten-ID (Einzelraum). */
  key: string;
  /** Raumname, wie bei der ersten Heizfläche eingegeben (Einzelraum: Heizflächen-Bezeichnung). */
  name: string;
  /** true, wenn der Raum über einen Raumnamen gebildet wurde. */
  named: boolean;
  /** Knoten-IDs der Heizflächen in Zeichenreihenfolge. */
  memberIds: string[];
  /** Erste Heizfläche – liefert die Raumdaten. */
  leadId: string;
  lead: RadiatorData;
}

export function roomNameOf(d: RadiatorData): string | undefined {
  const n = typeof d.room === 'string' ? d.room.trim() : '';
  return n === '' ? undefined : n;
}

export function roomKeyOf(nodeId: string, d: RadiatorData): string {
  const n = roomNameOf(d);
  return n ? `room:${n.toLocaleLowerCase('de')}` : nodeId;
}

export interface RoomIndex {
  rooms: RoomGroup[];
  /** Knoten-ID → Raum */
  roomOf: Map<string, RoomGroup>;
}

/** Fasst die Heizflächen zu Räumen zusammen. */
export function groupRooms(nodes: HydraNode[]): RoomIndex {
  const rooms: RoomGroup[] = [];
  const byKey = new Map<string, RoomGroup>();
  const roomOf = new Map<string, RoomGroup>();
  for (const n of nodes) {
    if (n.type !== 'radiator') continue;
    const d = n.data as RadiatorData;
    const key = roomKeyOf(n.id, d);
    let g = byKey.get(key);
    if (!g) {
      const name = roomNameOf(d);
      g = { key, name: name ?? d.label, named: !!name, memberIds: [], leadId: n.id, lead: d };
      byKey.set(key, g);
      rooms.push(g);
    }
    g.memberIds.push(n.id);
    roomOf.set(n.id, g);
  }
  return { rooms, roomOf };
}

/** Raumdaten einer Heizfläche (aus der ersten Heizfläche ihres Raums). */
export function roomDataOf(index: RoomIndex, nodeId: string, own: RadiatorData): RoomFields {
  const lead = index.roomOf.get(nodeId)?.lead ?? own;
  return {
    targetTemp: lead.targetTemp,
    roomStartTemp: lead.roomStartTemp,
    roomHeatCapacity: lead.roomHeatCapacity,
    roomHeatLoss: lead.roomHeatLoss,
    externalHeatSourceIds: lead.externalHeatSourceIds,
  };
}

/** Nur die Raumfelder aus einem Teil-Update. */
export function pickRoomFields(partial: Partial<RadiatorData>): Partial<RoomFields> {
  const out: Partial<RoomFields> = {};
  for (const k of ROOM_FIELDS) if (k in partial) (out as Record<string, unknown>)[k] = partial[k];
  return out;
}

/**
 * Überträgt die Raumdaten der ersten Heizfläche eines Raums auf alle weiteren
 * (z. B. nach dem Laden von Altdaten oder wenn eine Heizfläche einem Raum
 * beitritt). Gibt dieselbe Liste zurück, wenn nichts zu ändern war.
 */
export function syncRoomFields(nodes: HydraNode[]): HydraNode[] {
  const index = groupRooms(nodes);
  let changed = false;
  const out = nodes.map(n => {
    const g = index.roomOf.get(n.id);
    if (!g || g.leadId === n.id || !g.named) return n;
    const d = n.data as RadiatorData;
    const want = roomDataOf(index, n.id, d);
    const differs = ROOM_FIELDS.some(k => JSON.stringify(d[k] ?? null) !== JSON.stringify(want[k] ?? null));
    if (!differs) return n;
    changed = true;
    return { ...n, data: { ...d, ...want } } as HydraNode;
  });
  return changed ? out : nodes;
}

/**
 * Anteil jeder Heizfläche an der Raumheizlast (Summe 1 je Raum).
 *
 * Gewicht ist die Leistung der Heizfläche bei den Auslegungsbedingungen
 * (Vorlauf `supplyOf(id)`, Raumtemperatur `roomTemp`) und dem Volumenstrom
 * `flowOf(id)` – die Auslegung übergibt den größten zulässigen
 * (Mindestspreizung). So arbeiten alle Heizflächen eines Raums beim selben
 * Anteil ihrer Leistungsfähigkeit. Abgeschaltete Heizflächen erhalten 0.
 */
export function heatShares(
  room: RoomGroup,
  dataOf: (id: string) => RadiatorData,
  capacityW: (id: string) => number,
): Map<string, number> {
  const w = room.memberIds.map(id => [id, dataOf(id).disabled ? 0 : Math.max(0, capacityW(id))] as const);
  const sum = w.reduce((s, [, x]) => s + x, 0);
  const shares = new Map<string, number>();
  for (const [id, x] of w) {
    shares.set(id, sum > 0 ? x / sum : (dataOf(id).disabled ? 0 : 1 / Math.max(1, w.filter(([i]) => !dataOf(i).disabled).length)));
  }
  return shares;
}

/** Leistung einer Heizfläche bei Vorlauf, Raumtemperatur und Volumenstrom (stationär). */
export function emitterCapacityW(d: RadiatorData, flowM3h: number, supplyTemp: number, roomTemp: number): number {
  return computeEmitterHeat(d, flowM3h, supplyTemp, roomTemp).roomHeatW;
}

/**
 * Gleichgewichtstemperatur eines Raums mit mehreren Heizflächen: die Summe
 * ihrer Wärmeabgaben (jeweils mit der Ventilstellung bei dieser
 * Raumtemperatur) deckt den Wärmeverlust des Raums.
 */
export function roomEquilibriumTemp(
  members: { data: RadiatorData; supplyTemp: number; availablePressurePa: number }[],
  outsideTemp: number,
  roomHeatLoss: number,
): number {
  return computeEquilibriumRoomTemp(
    T => members.reduce((s, m) => s + radiatorHeatAtRoomTemp(m.data, m.supplyTemp, m.availablePressurePa, T), 0),
    outsideTemp,
    roomHeatLoss,
  );
}

/**
 * Änderung an einer Heizfläche, raumbewusst:
 * - Wechselt sie den Raum (`room`) und gibt es dort schon Heizflächen,
 *   übernimmt sie deren Raumdaten.
 * - Ändern sich Raumdaten einer Heizfläche mit Raumnamen, gelten sie für alle
 *   Heizflächen dieses Raums.
 */
export function updateEmitterInRoom(nodes: HydraNode[], id: string, partial: Record<string, unknown>): HydraNode[] {
  const target = nodes.find(n => n.id === id);
  if (!target || target.type !== 'radiator') {
    return nodes.map(n => (n.id === id ? ({ ...n, data: { ...n.data, ...partial } } as HydraNode) : n));
  }
  const updated = { ...(target.data as RadiatorData), ...partial } as RadiatorData;
  const key = roomKeyOf(id, updated);
  const named = roomNameOf(updated) !== undefined;
  const others = nodes.filter(n => n.type === 'radiator' && n.id !== id && roomKeyOf(n.id, n.data as RadiatorData) === key);

  let own: Partial<RadiatorData> = partial as Partial<RadiatorData>;
  let shared: Partial<RoomFields> = {};
  if (named && 'room' in partial && others.length > 0 && roomKeyOf(id, target.data as RadiatorData) !== key) {
    // Beitritt: Raumdaten des bestehenden Raums übernehmen
    const lead = others[0].data as RadiatorData;
    const fromRoom: Partial<RoomFields> = {};
    for (const k of ROOM_FIELDS) (fromRoom as Record<string, unknown>)[k] = lead[k];
    own = { ...partial, ...fromRoom };
  } else if (named) {
    shared = pickRoomFields(partial as Partial<RadiatorData>);
  }
  const shareIds = Object.keys(shared).length > 0 ? new Set(others.map(n => n.id)) : new Set<string>();
  return nodes.map(n => {
    if (n.id === id) return { ...n, data: { ...n.data, ...own } } as HydraNode;
    if (shareIds.has(n.id)) return { ...n, data: { ...n.data, ...shared } } as HydraNode;
    return n;
  });
}

/** Raumnamen im Netz (für die Auswahl), in Zeichenreihenfolge, ohne Dubletten. */
export function roomNames(nodes: HydraNode[]): string[] {
  return groupRooms(nodes).rooms.filter(r => r.named).map(r => r.name);
}
