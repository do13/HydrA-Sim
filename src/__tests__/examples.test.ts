import { describe, it, expect } from 'vitest';
import { exampleProjects } from '../utils/examples';
import { projectFileBase, parseNetworkJSON } from '../utils/export';
import type { GlobalParams } from '../types';

const params: GlobalParams = {
  outsideTemp: -5, simDuration: 3600, timeStep: 60, valveActuatorTime: 0,
  designSupplyTemp: 70, kvsMaxDpRadiator: 10000, kvsMaxFlowRadiator: 0.5,
  kvsMinSpread: 3, externalHeatSources: [],
};

/**
 * Die Beispielliste wird zur Build-Zeit aus `examples/` erzeugt
 * (`import.meta.glob`) – eine neue Datei erscheint also automatisch im Dropdown.
 */
describe('Beispielprojekte', () => {
  it('listet alle Dateien aus examples/ mit Projektnamen', () => {
    expect(exampleProjects.length).toBeGreaterThanOrEqual(9);

    const names = exampleProjects.map(e => e.name);
    // nach Anzeigename sortiert
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, 'de')));
    expect(names).toContain('Hydra Tool');
    expect(names).toContain('Reihenpuffer');

    for (const ex of exampleProjects) {
      expect(ex.file.endsWith('.json')).toBe(true);
      expect(ex.name.length).toBeGreaterThan(0);
      expect(Array.isArray(ex.net.nodes)).toBe(true);
      expect(ex.net.nodes.length).toBeGreaterThan(0);
      expect(Array.isArray(ex.net.edges)).toBe(true);
    }
  });

  it('Dateiname des Exports folgt dem Projektnamen', () => {
    expect(projectFileBase('Hydra Tool')).toBe('hydra-sim-hydra-tool');
    expect(projectFileBase('Wärme  &  Kälte')).toBe('hydra-sim-waerme-kaelte');
    expect(projectFileBase('   ')).toMatch(/^hydra-sim-netz-\d{4}-\d{2}-\d{2}$/);
    expect(projectFileBase(undefined)).toMatch(/^hydra-sim-netz-\d{4}-\d{2}-\d{2}$/);
  });

  it('Projektname übersteht den JSON-Roundtrip', () => {
    const payload = {
      version: 1 as const, name: 'Mein Projekt',
      nodes: [{ id: 'n1', type: 'radiator', position: { x: 0, y: 0 }, data: { label: 'R' } }],
      edges: [], globalParams: params,
    };
    const parsed = parseNetworkJSON(JSON.stringify(payload));
    expect(parsed?.name).toBe('Mein Projekt');
    expect(parsed?.nodes).toHaveLength(1);
    // Dateien ohne Namen bleiben lesbar
    const withoutName = parseNetworkJSON(JSON.stringify({ ...payload, name: undefined }));
    expect(withoutName?.name).toBeUndefined();
  });
});
