import type { ExternalHeatSource } from '../types';
import { ExternalHeatTable } from './ExternalHeatTable';

interface ExternalHeatModalProps {
  sources: ExternalHeatSource[];
  onUpdate: (sources: ExternalHeatSource[]) => void;
  onClose: () => void;
}

export function ExternalHeatModal({ sources, onUpdate, onClose }: ExternalHeatModalProps) {
  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
      <div className="bg-white rounded-lg shadow-xl max-w-2xl w-full max-h-[80vh] overflow-y-auto">
        <div className="sticky top-0 bg-gradient-to-r from-amber-50 to-amber-100 border-b border-amber-200 px-6 py-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold text-gray-900">⚡ Fremdwärmequellen verwalten</h2>
          <button
            onClick={onClose}
            className="text-gray-500 hover:text-gray-700 font-bold text-xl transition-colors"
          >
            ✕
          </button>
        </div>

        <div className="p-6">
          <ExternalHeatTable
            sources={sources}
            onUpdate={onUpdate}
          />
        </div>

        <div className="sticky bottom-0 bg-gray-50 border-t border-gray-200 px-6 py-3 flex justify-end">
          <button
            onClick={onClose}
            className="px-4 py-2 bg-amber-600 hover:bg-amber-500 text-white font-semibold rounded-lg transition-colors"
          >
            Fertig
          </button>
        </div>
      </div>
    </div>
  );
}
