import { describe, it, expect } from 'vitest';
import {
  PROJECTS_STORAGE_KEY, addVersion, deleteProject, deleteVersion,
  formatSavedAt, readProjects, writeProjects, type StorageLike, type StoredProject,
} from '../utils/localStore';
import type { NetworkExport } from '../utils/export';
import { measureNet, type Net } from './helpers/networks';
import valveInsertsExample from '../../examples/valve_inserts.json';

/** In-Memory-Ersatz für `localStorage` (Tests laufen ohne DOM). */
class FakeStorage implements StorageLike {
  map = new Map<string, string>();
  failNextWrite = false;
  getItem(key: string) { return this.map.get(key) ?? null; }
  setItem(key: string, value: string) {
    if (this.failNextWrite) {
      const err = new Error('Quota exceeded') as Error & { name: string };
      err.name = 'QuotaExceededError';
      throw err;
    }
    this.map.set(key, value);
  }
  removeItem(key: string) { this.map.delete(key); }
}

/** Minimales Netzwerk für die Tests (nur die Felder, die der Speicher braucht). */
function net(name: string, marker = 0): NetworkExport {
  return {
    version: 1,
    name,
    nodes: [{ id: `n${marker}`, type: 'source', position: { x: 0, y: 0 }, data: { label: 'Q', supplyTemp: 70 } }],
    edges: [],
    globalParams: {
      outsideTemp: -5, simDuration: 3600, timeStep: 60, valveActuatorTime: 0,
      designSupplyTemp: 70, kvsMaxDpRadiator: 10000, kvsMaxFlowRadiator: 0.5,
      kvsMinSpread: 3, externalHeatSources: [],
    },
  } as unknown as NetworkExport;
}

describe('Local-Storage-Speicher – Lesen und Schreiben', () => {
  it('liest bei leerem Speicher eine leere Liste', () => {
    expect(readProjects(new FakeStorage())).toEqual([]);
    expect(readProjects(undefined)).toEqual([]);
  });

  it('schreibt und liest Projekte zurück', () => {
    const storage = new FakeStorage();
    const projects: StoredProject[] = [{
      id: 'p1', name: 'Test', versions: [{ id: 'v1', savedAt: 1000, name: 'Test', data: net('Test') }],
    }];
    expect(writeProjects(projects, storage)).toEqual({ ok: true });
    expect(readProjects(storage)).toEqual(projects);
    expect(storage.getItem(PROJECTS_STORAGE_KEY)).toBeTruthy();
  });

  it('meldet einen vollen Speicher verständlich', () => {
    const storage = new FakeStorage();
    storage.failNextWrite = true;
    const result = writeProjects([], storage);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).toMatch(/voll/i);
  });

  it('übersteht beschädigten Inhalt', () => {
    const storage = new FakeStorage();
    storage.setItem(PROJECTS_STORAGE_KEY, '{kein json');
    expect(readProjects(storage)).toEqual([]);
    storage.setItem(PROJECTS_STORAGE_KEY, '"kein array"');
    expect(readProjects(storage)).toEqual([]);
  });
});

describe('Versionierung', () => {
  it('legt beim ersten Speichern ein Projekt mit einer Version an', () => {
    const { projects, projectId, version } = addVersion([], undefined, 'Haus A', net('Haus A'), 1000);
    expect(projects).toHaveLength(1);
    expect(projects[0].name).toBe('Haus A');
    expect(projects[0].versions).toEqual([version]);
    expect(projectId).toBe(projects[0].id);
    expect(version.savedAt).toBe(1000);
  });

  it('speichert immer eine neue Version – alte bleiben erhalten', () => {
    const first = addVersion([], undefined, 'Haus A', net('Haus A', 1), 1000);
    const second = addVersion(first.projects, first.projectId, 'Haus A', net('Haus A', 2), 2000);
    const third = addVersion(second.projects, second.projectId, 'Haus A', net('Haus A', 3), 3000);

    expect(third.projects).toHaveLength(1);
    const versions = third.projects[0].versions;
    expect(versions).toHaveLength(3);
    // neueste zuerst
    expect(versions.map(v => v.savedAt)).toEqual([3000, 2000, 1000]);
    expect(versions.map(v => v.name)).toEqual(['Haus A', 'Haus A', 'Haus A']);
    expect(third.projectId).toBe(first.projectId);
  });

  it('übernimmt Namensänderungen in Projekt und Version', () => {
    const first = addVersion([], undefined, 'Alt', net('Alt'), 1000);
    const renamed = addVersion(first.projects, first.projectId, 'Neu', net('Neu'), 2000);
    expect(renamed.projects[0].name).toBe('Neu');
    expect(renamed.projects[0].versions.map(v => v.name)).toEqual(['Neu', 'Alt']);
  });

  it('legt für ein unbekanntes Projekt ein neues an', () => {
    const a = addVersion([], undefined, 'A', net('A'), 1000);
    const b = addVersion(a.projects, 'gibt-es-nicht', 'B', net('B'), 2000);
    expect(b.projects.map(p => p.name)).toEqual(['B', 'A']);
  });
});

describe('Löschen', () => {
  const setup = () => {
    const a1 = addVersion([], undefined, 'A', net('A', 1), 1000);
    const a2 = addVersion(a1.projects, a1.projectId, 'A', net('A', 2), 2000);
    const b1 = addVersion(a2.projects, undefined, 'B', net('B', 1), 3000);
    return { projects: b1.projects, projectA: a1.projectId, projectB: b1.projectId };
  };

  it('löscht eine einzelne Version und behält die anderen', () => {
    const { projects, projectA } = setup();
    const newest = projects.find(p => p.id === projectA)!.versions[0].id;
    const next = deleteVersion(projects, projectA, newest);

    const a = next.find(p => p.id === projectA)!;
    expect(a.versions).toHaveLength(1);
    expect(a.versions[0].savedAt).toBe(1000);
    expect(next).toHaveLength(2); // Projekt B unberührt
  });

  it('entfernt ein Projekt, wenn die letzte Version gelöscht wird', () => {
    const { projects, projectA } = setup();
    const versionIds = projects.find(p => p.id === projectA)!.versions.map(v => v.id);
    const step1 = deleteVersion(projects, projectA, versionIds[0]);
    const step2 = deleteVersion(step1, projectA, versionIds[1]);
    expect(step2.map(p => p.name)).toEqual(['B']);
  });

  it('löscht ein ganzes Projekt mit allen Versionen', () => {
    const { projects, projectA, projectB } = setup();
    const next = deleteProject(projects, projectA);
    expect(next.map(p => p.id)).toEqual([projectB]);
    expect(next[0].versions).toHaveLength(1);
  });
});

describe('Zeitstempel', () => {
  it('formatiert Datum und Uhrzeit', () => {
    const text = formatSavedAt(Date.UTC(2026, 8, 24, 19, 30));
    expect(text.length).toBeGreaterThan(0);
    expect(text).toMatch(/2026/);
    expect(text).toMatch(/:/);
  });
});

describe('Gespeicherte Netze bleiben vollständig', () => {
  it('stellt ein Beispielnetz verlustfrei wieder her (inkl. gleicher Engine-Zahlen)', () => {
    const storage = new FakeStorage();
    const example = valveInsertsExample as unknown as NetworkExport;

    const { projects, projectId } = addVersion([], undefined, 'Ventileinsätze', example, 1000);
    expect(writeProjects(projects, storage)).toEqual({ ok: true });

    const version = readProjects(storage).find(p => p.id === projectId)!.versions[0];
    // Der Speicher ist ein reiner JSON-Rundlauf: keine Information geht verloren
    expect(version.data).toEqual(JSON.parse(JSON.stringify(example)));
    // …und der hydraulische Abgleich liefert dieselben Zahlen
    expect(measureNet(version.data as unknown as Net)).toEqual(measureNet(example as unknown as Net));
  });
});
