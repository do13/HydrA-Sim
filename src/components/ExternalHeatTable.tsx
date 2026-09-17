import { useState } from 'react';
import type { ExternalHeatSource, ExternalHeatEntry } from '../types';

interface ExternalHeatTableProps {
  sources: ExternalHeatSource[];
  onUpdate: (sources: ExternalHeatSource[]) => void;
}

export function ExternalHeatTable({ sources, onUpdate }: ExternalHeatTableProps) {
  const [expandedSourceId, setExpandedSourceId] = useState<string | null>(null);

  const addSource = () => {
    const newId = `external-heat-${Date.now()}`;
    const newSource: ExternalHeatSource = {
      id: newId,
      label: `Quelle ${sources.length + 1}`,
      entries: [],
    };
    onUpdate([...sources, newSource]);
    setExpandedSourceId(newId);
  };

  const updateSourceLabel = (id: string, label: string) => {
    onUpdate(sources.map(s => s.id === id ? { ...s, label } : s));
  };

  const deleteSource = (id: string) => {
    onUpdate(sources.filter(s => s.id !== id));
    if (expandedSourceId === id) setExpandedSourceId(null);
  };

  const addEntry = (sourceId: string) => {
    onUpdate(sources.map(s =>
      s.id === sourceId
        ? { ...s, entries: [...s.entries, { startTime: 0, endTime: 60, powerW: 100 }].sort((a, b) => a.startTime - b.startTime) }
        : s
    ));
  };

  const updateEntry = (sourceId: string, entryIdx: number, entry: ExternalHeatEntry) => {
    onUpdate(sources.map(s =>
      s.id === sourceId
        ? {
            ...s,
            entries: s.entries.map((e, i) => i === entryIdx ? entry : e).sort((a, b) => a.startTime - b.startTime),
          }
        : s
    ));
  };

  const deleteEntry = (sourceId: string, entryIdx: number) => {
    onUpdate(sources.map(s =>
      s.id === sourceId
        ? { ...s, entries: s.entries.filter((_, i) => i !== entryIdx) }
        : s
    ));
  };

  if (sources.length === 0) {
    return (
      <div className="text-center py-6">
        <p className="text-gray-500 mb-3">Keine Fremdwärmequellen definiert</p>
        <button
          onClick={addSource}
          className="bg-blue-600 hover:bg-blue-500 text-white font-semibold px-4 py-2 rounded transition-colors"
        >
          + Neue Quelle
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-1.5">
      {sources.map(source => (
        <div key={source.id} className="border border-gray-300 rounded bg-white text-xs">
          {/* Source header */}
          <div
            className="flex items-center gap-1.5 px-2 py-1.5 cursor-pointer hover:bg-gray-50 transition-colors"
            onClick={() => setExpandedSourceId(expandedSourceId === source.id ? null : source.id)}
          >
            <span className="text-gray-400">{expandedSourceId === source.id ? '▼' : '▶'}</span>
            <input
              type="text"
              value={source.label}
              onChange={e => updateSourceLabel(source.id, e.target.value)}
              onClick={e => e.stopPropagation()}
              className="nodrag flex-1 border-0 bg-transparent text-xs font-medium text-gray-900 focus:outline-none focus:bg-blue-50 px-1 rounded"
              placeholder="Quelle"
            />
            <span className="text-gray-500 text-xs shrink-0">{source.entries.length} Einträge</span>
            <button
              onClick={e => {
                e.stopPropagation();
                deleteSource(source.id);
              }}
              className="text-red-600 hover:text-red-800 font-bold ml-auto"
            >
              ✕
            </button>
          </div>

          {/* Expanded entries */}
          {expandedSourceId === source.id && (
            <div className="border-t border-gray-200 bg-gray-50 p-2 space-y-1">
              {/* Entries table */}
              {source.entries.length > 0 && (
                <div className="space-y-0.5">
                  <div className="grid grid-cols-12 gap-0.5 text-gray-600 text-xs font-semibold mb-0.5">
                    <div className="col-span-3">Von (s)</div>
                    <div className="col-span-3">Bis (s)</div>
                    <div className="col-span-4">Leistung (W)</div>
                    <div className="col-span-2"></div>
                  </div>
                  {source.entries.map((entry, idx) => (
                    <div key={idx} className="grid grid-cols-12 gap-0.5 items-center">
                      <input
                        type="number"
                        value={entry.startTime}
                        onChange={e => updateEntry(source.id, idx, { ...entry, startTime: parseInt(e.target.value) || 0 })}
                        className="nodrag col-span-3 border border-gray-300 rounded px-1 py-0.5 text-xs focus:outline-none focus:ring-1 focus:ring-blue-400"
                        min="0"
                      />
                      <input
                        type="number"
                        value={entry.endTime}
                        onChange={e => updateEntry(source.id, idx, { ...entry, endTime: parseInt(e.target.value) || 0 })}
                        className="nodrag col-span-3 border border-gray-300 rounded px-1 py-0.5 text-xs focus:outline-none focus:ring-1 focus:ring-blue-400"
                        min="0"
                      />
                      <input
                        type="number"
                        value={entry.powerW}
                        onChange={e => updateEntry(source.id, idx, { ...entry, powerW: parseFloat(e.target.value) || 0 })}
                        className="nodrag col-span-4 border border-gray-300 rounded px-1 py-0.5 text-xs focus:outline-none focus:ring-1 focus:ring-blue-400"
                        min="0"
                        step="10"
                      />
                      <button
                        onClick={() => deleteEntry(source.id, idx)}
                        className="col-span-2 text-red-600 hover:text-red-800 font-bold text-center"
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                </div>
              )}

      {/* Add entry button */}
              <button
                onClick={() => addEntry(source.id)}
                className="w-full mt-2 text-sm bg-blue-100 text-blue-700 hover:bg-blue-200 px-3 py-1.5 rounded font-medium transition-colors"
              >
                + Zeile
              </button>
            </div>
          )}
        </div>
      ))}

      {/* Add source button */}
      <button
        onClick={addSource}
        className="w-full text-sm bg-blue-600 hover:bg-blue-500 text-white font-semibold py-2 rounded transition-colors"
      >
        + Quelle
      </button>
    </div>
  );
}
