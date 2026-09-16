import { getBezierPath, EdgeLabelRenderer, BaseEdge } from '@xyflow/react';
import type { EdgeProps } from '@xyflow/react';
import type { PipeEdgeData } from '../../types';
import { useHydraulics } from '../../context/HydraulicsContext';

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
  const computedFlow = hydraulics?.edgeFlows.get(id);
  const pressureDrop = hydraulics?.edgePressureDrops.get(id);

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        style={{
          stroke: selected ? '#2563eb' : computedFlow !== undefined ? '#6366f1' : '#94a3b8',
          strokeWidth: selected ? 3 : 2,
        }}
      />
      {data && (
        <EdgeLabelRenderer>
          <div
            className="absolute pointer-events-auto bg-white border border-gray-200 rounded px-1.5 py-0.5 text-xs text-gray-600 shadow-sm select-none leading-tight"
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)` }}
          >
            <span>{data.length} m · DN{data.innerDiameter}</span>
            {computedFlow !== undefined && (
              <span className="block text-indigo-600 font-medium">
                {computedFlow.toFixed(3)} m³/h
              </span>
            )}
            {pressureDrop !== undefined && (
              <span className="block text-orange-500">
                Δp {pressureDrop < 1000
                  ? `${pressureDrop.toFixed(0)} Pa`
                  : `${(pressureDrop / 1000).toFixed(2)} kPa`}
              </span>
            )}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
