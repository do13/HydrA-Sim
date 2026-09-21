import type { NetworkExport } from './export';

export interface ExampleProject {
  /** Dateiname im Ordner `examples/` (Schlüssel für das Dropdown). */
  file: string;
  /** Anzeigename: `name` aus der Datei, sonst der Dateiname ohne Endung. */
  name: string;
  net: NetworkExport;
}

/**
 * Alle Beispieldateien aus `examples/`.
 *
 * `import.meta.glob` wird zur **Build-Zeit** ausgewertet: Eine neue (oder
 * geänderte) Datei in `examples/` erscheint nach dem nächsten Build automatisch
 * im Dropdown – hier muss nichts angepasst werden. Angezeigt wird der
 * Projektname (`name`) aus der Datei, ersatzweise der Dateiname.
 */
const modules = import.meta.glob('../../examples/*.json', { eager: true }) as
  Record<string, { default: unknown }>;

export const exampleProjects: ExampleProject[] = Object.entries(modules)
  .map(([path, mod]) => {
    const file = path.split('/').pop() ?? path;
    const net = mod.default as NetworkExport;
    const fileBase = file.replace(/\.json$/i, '');
    const name = typeof net?.name === 'string' && net.name.trim() ? net.name.trim() : fileBase;
    return { file, name, net };
  })
  .sort((a, b) => a.name.localeCompare(b.name, 'de'));
