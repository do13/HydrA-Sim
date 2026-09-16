import { useCallback, useState } from 'react';
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  Controls,
  MiniMap,
  useNodesState,
  useEdgesState,
  useReactFlow,
  type Connection,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';

import { SourceNode } from './components/nodes/SourceNode';
import { PumpNode } from './components/nodes/PumpNode';
import { TeeNode } from './components/nodes/TeeNode';
import { RadiatorNode } from './components/nodes/RadiatorNode';
import { PipeEdge } from './components/edges/PipeEdge';
import { Toolbar } from './components/Toolbar';
import { PropertiesPanel } from './components/PropertiesPanel';

import {
  createDefaultNode,
  type HydraNode,
  type PipeEdgeData,
  type HydraNodeKind,
  type GlobalParams,
  type PipeData,
} from './types';

const nodeTypes = { source: SourceNode, pump: PumpNode, tee: TeeNode, radiator: RadiatorNode };
const edgeTypes = { pipe: PipeEdge };

const initialNodes: HydraNode[] = [
  {
    id: 'source-0',
    type: 'source',
    position: { x: 60, y: 210 },
    data: { label: 'Wärmequelle', supplyTemp: 70 },
  },
  {
    id: 'pump-0',
    type: 'pump',
    position: { x: 270, y: 210 },
    data: { label: 'Pumpe', mode: 'constant-pressure', constantPressure: 5000, constantFlow: 0.5 },
  },
  {
    id: 'tee-0',
    type: 'tee',
    position: { x: 490, y: 222 },
    data: { label: 'T-Stück' },
  },
  {
    id: 'radiator-0',
    type: 'radiator',
    position: { x: 660, y: 110 },
    data: {
      label: 'HK Wohnzimmer',
      nominalPower: 1500,
      kVs: 0.4,
      targetTemp: 20,
      proportionalBand: 2,
      roomStartTemp: 15,
      roomHeatCapacity: 50,
      roomHeatLoss: 100,
    },
  },
  {
    id: 'radiator-1',
    type: 'radiator',
    position: { x: 490, y: 390 },
    data: {
      label: 'HK Schlafzimmer',
      nominalPower: 1000,
      kVs: 0.3,
      targetTemp: 18,
      proportionalBand: 2,
      roomStartTemp: 14,
      roomHeatCapacity: 40,
      roomHeatLoss: 80,
    },
  },
];

const initialEdges: PipeEdgeData[] = [
  { id: 'pipe-0', source: 'source-0', target: 'pump-0', type: 'pipe', data: { innerDiameter: 20, length: 2 } },
  { id: 'pipe-1', source: 'pump-0', target: 'tee-0', type: 'pipe', data: { innerDiameter: 18, length: 5 } },
  { id: 'pipe-2', source: 'tee-0', sourceHandle: 'a', target: 'radiator-0', type: 'pipe', data: { innerDiameter: 15, length: 4 } },
  { id: 'pipe-3', source: 'tee-0', sourceHandle: 'b', target: 'radiator-1', type: 'pipe', data: { innerDiameter: 15, length: 6 } },
];

function FlowApp() {
  const [nodes, setNodes, onNodesChange] = useNodesState<HydraNode>(initialNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<PipeEdgeData>(initialEdges);
  const [globalParams, setGlobalParams] = useState<GlobalParams>({
    outsideTemp: -5,
    simDuration: 7200,
    timeStep: 60,
  });

  const { screenToFlowPosition } = useReactFlow();

  const selectedNode = (nodes.find(n => n.selected) as HydraNode) ?? null;
  const selectedEdge = (edges.find(e => e.selected) as PipeEdgeData) ?? null;

  const onConnect = useCallback(
    (connection: Connection) => {
      const newEdge: PipeEdgeData = {
        id: `pipe-${Date.now()}`,
        source: connection.source,
        target: connection.target,
        sourceHandle: connection.sourceHandle ?? undefined,
        targetHandle: connection.targetHandle ?? undefined,
        type: 'pipe',
        data: { innerDiameter: 15, length: 5 },
      };
      setEdges(es => [...es, newEdge]);
    },
    [setEdges]
  );

  const onDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  }, []);

  const onDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      const kind = e.dataTransfer.getData('application/hydra-node') as HydraNodeKind;
      if (!kind) return;
      const position = screenToFlowPosition({ x: e.clientX, y: e.clientY });
      setNodes(ns => [...ns, createDefaultNode(kind, position)]);
    },
    [screenToFlowPosition, setNodes]
  );

  const handleUpdateNode = useCallback(
    (id: string, partial: Record<string, unknown>) => {
      setNodes(ns =>
        ns.map(n => (n.id === id ? ({ ...n, data: { ...n.data, ...partial } } as HydraNode) : n))
      );
    },
    [setNodes]
  );

  const handleUpdateEdge = useCallback(
    (id: string, partial: Partial<PipeData>) => {
      setEdges(es =>
        es.map(e =>
          e.id === id
            ? ({ ...e, data: { ...(e.data ?? {}), ...partial } as PipeData } as PipeEdgeData)
            : e
        )
      );
    },
    [setEdges]
  );

  return (
    <div className="h-screen flex flex-col overflow-hidden bg-gray-100">
      <header className="h-12 bg-blue-700 text-white flex items-center px-4 gap-3 shrink-0 shadow-md z-10">
        <span className="font-bold text-lg tracking-wide">HydrA-Sim</span>
        <span className="text-blue-300 text-xs hidden sm:block">
          Hydraulischer Abgleich – Simulation
        </span>
        <div className="ml-auto">
          <button
            className="bg-green-500 hover:bg-green-400 active:bg-green-600 text-white font-semibold px-4 py-1.5 rounded-lg text-sm transition-colors"
            onClick={() => alert('Simulation kommt in Phase 2–3 🔧')}
          >
            ▶ Simulation starten
          </button>
        </div>
      </header>

      <div className="flex flex-1 overflow-hidden">
        <Toolbar
          globalParams={globalParams}
          onUpdateGlobal={p => setGlobalParams(prev => ({ ...prev, ...p }))}
        />

        <div className="flex-1 relative" onDragOver={onDragOver} onDrop={onDrop}>
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            fitView
            fitViewOptions={{ padding: 0.2 }}
            deleteKeyCode={['Backspace', 'Delete']}
            snapToGrid
            snapGrid={[10, 10]}
            minZoom={0.3}
            maxZoom={2}
          >
            <Background color="#d1d5db" gap={20} size={1} />
            <Controls />
            <MiniMap
              nodeColor={n => {
                switch (n.type) {
                  case 'source': return '#3b82f6';
                  case 'pump': return '#f97316';
                  case 'tee': return '#9ca3af';
                  case 'radiator': return '#ef4444';
                  default: return '#94a3b8';
                }
              }}
            />
          </ReactFlow>
        </div>

        <PropertiesPanel
          selectedNode={selectedNode}
          selectedEdge={selectedEdge}
          onUpdateNode={handleUpdateNode}
          onUpdateEdge={handleUpdateEdge}
        />
      </div>
    </div>
  );
}

export default function App() {
  return (
    <ReactFlowProvider>
      <FlowApp />
    </ReactFlowProvider>
  );
}
