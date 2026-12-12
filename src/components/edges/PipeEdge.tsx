import { getBezierPath, EdgeLabelRenderer, BaseEdge, useReactFlow } from '@xyflow/react';
import type { EdgeProps } from '@xyflow/react';
import type { PipeEdgeData } from '../../types';
import { useHydraulics } from '../../context/HydraulicsContext';
import { useTopology } from '../../context/TopologyContext';
import { formatPressure } from '../../utils/units';
import { getFitting, fittingMaxSetting, formatFittingSetting } from '../../utils/fittings';

// ── Leitungsfarbe nach Fluid-Rolle (Phase 15) ────────────────────────────────
const RAIL_COLOURS = {
  vl: '#ef4444',   // Vorlauf
  rl: '#3b82f6',   // Rücklauf
  both: '#6366f1', // Einlinien-Darstellung (VL + RL)
} as const;

const RAIL_LABELS = { vl: 'VL', rl: 'RL', both: '' } as const;

export function PipeEdge({
  id,
  sourceX, sourceY, sourcePosition,
  targetX, targetY, targetPosition,
  data,
  selected,
}: EdgeProps<PipeEdgeData>) {
  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX, sourceY, sourcePosition,
    targetX, targetY, targetPosition,
  });
  const hydraulics = useHydraulics();
  const topology = useTopology();
  const rail = topology?.railByEdge.get(id) ?? 'both';
  const computedFlow = hydraulics?.edgeFlows.get(id);
  const pressureDrop = hydraulics?.edgePressureDrops.get(id);
  const { setEdges, getViewport } = useReactFlow();

  const offsetX = data?.labelOffsetX ?? 0;
  const offsetY = data?.labelOffsetY ?? 0;

  const handleMouseDown = (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const initX = offsetX;
    const initY = offsetY;

    const onMove = (me: MouseEvent) => {
      const { zoom } = getViewport();
      setEdges(es => es.map(edge =>
        edge.id === id
          ? { ...edge, data: { ...(edge.data ?? {}), labelOffsetX: initX + (me.clientX - startX) / zoom, labelOffsetY: initY + (me.clientY - startY) / zoom } }
          : edge
      ));
    };
    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  };

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        style={{
          stroke: selected ? '#2563eb' : RAIL_COLOURS[rail],
          strokeWidth: selected ? 3 : rail === 'both' ? 2 : 2.5,
        }}
      />
      {data && (
        <EdgeLabelRenderer>
          <div
            className="absolute pointer-events-auto bg-white border border-gray-200 rounded px-1.5 py-0.5 text-xs text-gray-600 shadow-sm select-none leading-tight"
            style={{
              transform: `translate(-50%, -50%) translate(${labelX + offsetX}px,${labelY + offsetY}px)`,
              cursor: 'grab',
            }}
            onMouseDown={handleMouseDown}
          >
            <span className="flex items-center gap-1">
              {rail !== 'both' && (
                <span
                  className="font-semibold"
                  style={{ color: RAIL_COLOURS[rail] }}
                  title={rail === 'vl' ? 'Nur Vorlauf' : 'Nur Rücklauf'}
                >
                  {RAIL_LABELS[rail]}
                </span>
              )}
              <span>{data.length} m · DN{data.innerDiameter}</span>
              {data.balancingValve && getFitting(data.balancingValve.type) && (
                <span className="text-emerald-700" title={getFitting(data.balancingValve.type)!.name}>
                  ⊗ {getFitting(data.balancingValve.type)!.name.replace(/^(IMI TA|Oventrop) /, '').replace(/ \(.*\)$/, '')} · {formatFittingSetting(data.balancingValve.setting ?? fittingMaxSetting(getFitting(data.balancingValve.type)!))}
                </span>
              )}
            </span>
            {computedFlow !== undefined && (
              <span className="block text-indigo-600 font-medium">
                {computedFlow.toFixed(3)} m³/h
              </span>
            )}
            {pressureDrop !== undefined && (
              <span className="block text-orange-500">
                Δp {formatPressure(pressureDrop)}
              </span>
            )}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
