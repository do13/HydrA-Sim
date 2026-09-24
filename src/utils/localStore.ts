/**
 * Projektspeicher im Local Storage (mit Versionierung).
 *
 * Neben dem JSON-Import/-Export können Projekte lokal im Browser abgelegt
 * werden. **Jedes Speichern legt eine neue Version an** – eine ältere Fassung
 * bleibt also erhalten, bis sie (oder das ganze Projekt) gelöscht wird.
 *
 * Aufbau des Speicherinhalts (Schlüssel `hydra.projects.v1`):
 *
 *     [ { id, name, versions: [ { id, savedAt, name, data }, … ] }, … ]
 *
 * Gespeichert wird das vollständige Netzwerk (`NetworkExport`), also Knoten,
 * Kanten, globale Parameter, Ventileinstellungen und Snapshots.
 *
 * Alle Funktionen sind rein (Eingabe → neue Ausgabe); nur `readProjects` und
 * `writeProjects` sprechen mit dem Storage. Dadurch sind sie testbar, und für
 * Tests kann ein Storage-Double übergeben werden.
 */

import type { NetworkExport } from './export';

export const PROJECTS_STORAGE_KEY = 'hydra.projects.v1';

/** Eine gespeicherte Fassung eines Projekts. */
export interface StoredVersion {
  id: string;
  /** Zeitstempel der Speicherung [ms seit Epoche]. */
  savedAt: number;
  /** Projektname zum Zeitpunkt der Speicherung. */
  name: string;
  data: NetworkExport;
}

/** Ein Projekt mit allen gespeicherten Fassungen (neueste zuerst). */
export interface StoredProject {
  id: string;
  /** Zuletzt gespeicherter Name. */
  name: string;
  /** Neueste Version zuerst. */
  versions: StoredVersion[];
}

/** Minimales Storage-Interface (`localStorage` oder Test-Double). */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** Laufende Nummer, damit IDs auch bei mehreren Speicherungen pro Millisekunde eindeutig sind. */
let _seq = 0;
function newId(prefix: string, now: number): string {
  return `${prefix}-${now}-${++_seq}`;
}

function defaultStorage(): StorageLike | undefined {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : undefined;
  } catch {
    return undefined; // z. B. blockierter Speicher in Privatmodus
  }
}

function isProject(value: unknown): value is StoredProject {
  const p = value as StoredProject | null;
  return !!p && typeof p.id === 'string' && typeof p.name === 'string' && Array.isArray(p.versions);
}

/** Gespeicherte Projekte lesen (leeres Array bei fehlendem/ungültigem Inhalt). */
export function readProjects(storage: StorageLike | undefined = defaultStorage()): StoredProject[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(PROJECTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isProject) : [];
  } catch {
    return [];
  }
}

/** Projekte schreiben; Fehler (z. B. voller Speicher) werden zurückgemeldet. */
export function writeProjects(
  projects: StoredProject[],
  storage: StorageLike | undefined = defaultStorage(),
): { ok: true } | { ok: false; error: string } {
  if (!storage) return { ok: false, error: 'Local Storage ist nicht verfügbar' };
  try {
    storage.setItem(PROJECTS_STORAGE_KEY, JSON.stringify(projects));
    return { ok: true };
  } catch (e) {
    const quota = e instanceof Error && (e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED');
    return {
      ok: false,
      error: quota
        ? 'Der lokale Speicher ist voll – bitte alte Versionen oder Projekte löschen'
        : 'Speichern im lokalen Speicher fehlgeschlagen',
    };
  }
}

/**
 * Neue Version anlegen: hängt sie an ein bestehendes Projekt an oder eröffnet
 * ein neues Projekt (wenn `projectId` unbekannt/leer ist).
 */
export function addVersion(
  projects: StoredProject[],
  projectId: string | undefined,
  name: string,
  data: NetworkExport,
  now: number = Date.now(),
): { projects: StoredProject[]; projectId: string; version: StoredVersion } {
  const version: StoredVersion = { id: newId('v', now), savedAt: now, name, data };
  const existing = projectId ? projects.find(p => p.id === projectId) : undefined;

  if (!existing) {
    const project: StoredProject = { id: newId('p', now), name, versions: [version] };
    return { projects: [project, ...projects], projectId: project.id, version };
  }
  return {
    projects: projects.map(p => p.id === existing.id
      ? { ...p, name, versions: [version, ...p.versions] }
      : p),
    projectId: existing.id,
    version,
  };
}

/** Eine einzelne Version löschen. Leere Projekte werden dabei entfernt. */
export function deleteVersion(
  projects: StoredProject[],
  projectId: string,
  versionId: string,
): StoredProject[] {
  return projects
    .map(p => p.id === projectId
      ? { ...p, versions: p.versions.filter(v => v.id !== versionId) }
      : p)
    .filter(p => p.versions.length > 0);
}

/** Ein ganzes Projekt mit allen Versionen löschen. */
export function deleteProject(projects: StoredProject[], projectId: string): StoredProject[] {
  return projects.filter(p => p.id !== projectId);
}

/** Zeitstempel für die Anzeige (lokal, mit vierstelligem Jahr). */
export function formatSavedAt(savedAt: number): string {
  try {
    return new Date(savedAt).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' });
  } catch {
    return new Date(savedAt).toISOString();
  }
}
