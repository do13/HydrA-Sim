import { useState } from 'react';
import {
  formatSavedAt, type StoredProject, type StoredVersion,
} from '../utils/localStore';

interface StorageModalProps {
  /** Alle im lokalen Speicher abgelegten Projekte (neueste zuerst). */
  projects: StoredProject[];
  /** Projekt, zu dem beim Speichern eine neue Version angehängt wird. */
  currentProjectId?: string;
  /** Name, unter dem gespeichert würde (Projektname der Titelleiste). */
  projectName: string;
  onSave: () => void;
  onLoad: (project: StoredProject, version: StoredVersion) => void;
  onDeleteVersion: (projectId: string, versionId: string) => void;
  onDeleteProject: (projectId: string) => void;
  onClose: () => void;
}

/** Anzahl Versionen + jüngster Zeitstempel eines Projekts. */
function summarize(project: StoredProject): string {
  const count = project.versions.length;
  const newest = project.versions[0];
  const label = `${count} Version${count !== 1 ? 'en' : ''}`;
  return newest ? `${label} · zuletzt ${formatSavedAt(newest.savedAt)}` : label;
}

/**
 * Verwaltung der lokal gespeicherten Projekte.
 *
 * Jedes Speichern legt eine **neue Version** an; ältere Fassungen bleiben
 * erhalten, bis sie einzeln oder mit dem ganzen Projekt gelöscht werden.
 * Gelöscht wird sofort (kein Papierkorb) – die Löschknöpfe sind deshalb
 * zurückhaltend gestaltet und beschriftet.
 */
export function StorageModal({
  projects, currentProjectId, projectName, onSave, onLoad, onDeleteVersion, onDeleteProject, onClose,
}: StorageModalProps) {
  // Projekt aufklappen, in dem zuletzt gespeichert wurde
  const [expanded, setExpanded] = useState<string | undefined>(currentProjectId ?? projects[0]?.id);

  const currentProject = projects.find(p => p.id === currentProjectId);

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
      <div className="bg-white rounded-lg shadow-xl max-w-2xl w-full max-h-[80vh] flex flex-col">
        <div className="bg-gradient-to-r from-blue-50 to-blue-100 border-b border-blue-200 px-6 py-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold text-gray-900">🗄 Projekte im lokalen Speicher</h2>
          <button
            onClick={onClose}
            className="text-gray-500 hover:text-gray-700 font-bold text-xl transition-colors"
          >
            ✕
          </button>
        </div>

        <div className="px-6 py-4 border-b border-gray-200 bg-gray-50">
          <button
            onClick={onSave}
            className="w-full bg-blue-600 hover:bg-blue-500 text-white font-semibold py-2 rounded-lg text-sm transition-colors"
            title="Aktuellen Stand als neue Version ablegen"
          >
            💾 „{projectName.trim() || 'Unbenanntes Projekt'}“ als neue Version speichern
          </button>
          <p className="text-xs text-gray-500 mt-2">
            {currentProject
              ? `Neue Version wird an das geladene Projekt angehängt (${currentProject.versions.length} vorhanden).`
              : 'Es wird ein neues Projekt angelegt; weitere Speicherungen hängen an dieses Projekt an.'}
          </p>
        </div>

        <div className="overflow-y-auto flex-1 p-6 space-y-3">
          {projects.length === 0 && (
            <p className="text-sm text-gray-500">
              Noch nichts gespeichert. Der lokale Speicher liegt nur in diesem Browser
              (getrennt vom JSON-Export, keine Übertragung an einen Server).
            </p>
          )}

          {projects.map(project => {
            const isCurrent = project.id === currentProjectId;
            const isOpen = expanded === project.id;
            return (
              <div key={project.id} className={`border rounded-lg ${isCurrent ? 'border-blue-400' : 'border-gray-200'}`}>
                <div className="flex items-center gap-2 px-3 py-2 bg-gray-50 rounded-t-lg">
                  <button
                    onClick={() => setExpanded(isOpen ? undefined : project.id)}
                    className="flex-1 min-w-0 text-left"
                    title={isOpen ? 'Versionen ausblenden' : 'Versionen anzeigen'}
                  >
                    <span className="font-semibold text-sm text-gray-800 truncate">{project.name}</span>
                    <span className="block text-xs text-gray-500">{summarize(project)}</span>
                  </button>
                  {isCurrent && (
                    <span className="shrink-0 text-xs bg-blue-100 text-blue-700 px-2 py-0.5 rounded">geladen</span>
                  )}
                  <button
                    onClick={() => setExpanded(isOpen ? undefined : project.id)}
                    className="shrink-0 text-gray-400 hover:text-gray-600 text-xs"
                    aria-label={isOpen ? 'Versionen ausblenden' : 'Versionen anzeigen'}
                  >
                    {isOpen ? '▲' : '▼'}
                  </button>
                  <button
                    onClick={() => {
                      if (confirm(`Projekt „${project.name}“ mit allen ${project.versions.length} Versionen löschen?`)) {
                        onDeleteProject(project.id);
                      }
                    }}
                    className="shrink-0 text-xs text-red-600 hover:text-red-700 px-2 py-0.5 border border-red-200 rounded hover:bg-red-50"
                    title="Projekt mit allen Versionen löschen"
                  >
                    🗑 Projekt
                  </button>
                </div>

                {isOpen && (
                  <ul className="divide-y divide-gray-100">
                    {project.versions.map((version, index) => (
                      <li key={version.id} className="flex items-center gap-2 px-3 py-1.5 text-sm">
                        <span className="text-gray-600 tabular-nums">{formatSavedAt(version.savedAt)}</span>
                        {index === 0 && <span className="text-xs text-gray-400">(neueste)</span>}
                        <span className="ml-auto flex items-center gap-1">
                          <button
                            onClick={() => onLoad(project, version)}
                            className="text-xs bg-indigo-500 hover:bg-indigo-400 text-white font-medium px-2 py-0.5 rounded transition-colors"
                            title="Diese Version laden"
                          >
                            ↓ Laden
                          </button>
                          <button
                            onClick={() => {
                              if (confirm(`Version vom ${formatSavedAt(version.savedAt)} löschen?`)) {
                                onDeleteVersion(project.id, version.id);
                              }
                            }}
                            className="text-xs text-red-600 hover:bg-red-50 px-1.5 py-0.5 rounded"
                            title="Diese Version löschen"
                          >
                            🗑
                          </button>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
        </div>

        <div className="bg-gray-50 border-t border-gray-200 px-6 py-3 flex items-center justify-between">
          <span className="text-xs text-gray-500">
            {projects.length} Projekt{projects.length !== 1 ? 'e' : ''} gespeichert
          </span>
          <button
            onClick={onClose}
            className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white font-semibold rounded-lg text-sm transition-colors"
          >
            Fertig
          </button>
        </div>
      </div>
    </div>
  );
}
