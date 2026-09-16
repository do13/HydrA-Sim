import { getBezierPath, EdgeLabelRenderer, BaseEdge } from '@xyflow/react';
import type { EdgeProps } from '@xyflow/react';
import type { PipeEdgeData } from '../../types';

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

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        style={{
          stroke: selected ? '#2563eb' : '#94a3b8',
          strokeWidth: selected ? 3 : 2,
        }}
      />
      {data && (
        <EdgeLabelRenderer>
          <div
            className="absolute pointer-events-auto bg-white border border-gray-200 rounded px-1.5 py-0.5 text-xs text-gray-600 shadow-sm select-none"
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)` }}
          >
            {data.length} m · DN{data.innerDiameter}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
