import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import { BufferSourceNode } from './components/nodes/BufferSourceNode';
import { PipeEdge } from './components/edges/PipeEdge';
import { Toolbar } from './components/Toolbar';
import { PropertiesPanel } from './components/PropertiesPanel';
import { Charts } from './components/Charts';
import { HydraulicsContext } from './context/HydraulicsContext';
import { SimTimelineContext } from './context/SimTimelineContext';
import { solveHydraulics, type HydraulicResult } from './engine/hydraulics';
import { runSimulation, type SimulationResult } from './engine/simulation';
import type { RadiatorFlow } from './engine/hydraulics';
import { exportNetworkJSON, parseNetworkJSON } from './utils/export';

import {
  createDefaultNode,
  type HydraNode,
  type PipeEdgeData,
  type HydraNodeKind,
  type GlobalParams,
  type PipeData,
  type RadiatorData,
  type SourceData,
  type BufferSourceData,
} from './types';

const nodeTypes = { source: SourceNode, pump: PumpNode, tee: TeeNode, radiator: RadiatorNode, 'buffer-source': BufferSourceNode };
const edgeTypes = { pipe: PipeEdge };

const initialNodes: HydraNode[] = [
  {
    id: 'source-0',
    type: 'source',
    position: { x: 60, y: 210 },
    data: { label: 'Wärmequelle', supplyTemp: 50 },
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
      roomStartTemp: 18,
      roomHeatCapacity: 500,
      roomHeatLoss: 15,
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
      targetTemp: 20,
      proportionalBand: 2,
      roomStartTemp: 18,
      roomHeatCapacity: 400,
      roomHeatLoss: 12,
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
    simDuration: 36000,
    timeStep: 60,
    valveActuatorTime: 600,
  });
  const [hydraulicResult, setHydraulicResult] = useState<HydraulicResult | null>(null);
  const [simResult, setSimResult] = useState<SimulationResult | null>(null);
  const [simTruncated, setSimTruncated] = useState(false);
  const [simRunning, setSimRunning] = useState(false);
  const [selectedTimeIdx, setSelectedTimeIdx] = useState<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const solveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleSolveHydraulics = useCallback(() => {
    const radiatorTemps = new Map(
      nodes.filter(n => n.type === 'radiator')
        .map(n => [n.id, (n.data as RadiatorData).roomStartTemp])
    );
    const sourceNode = nodes.find(n => n.type === 'source');
    const bufNode = nodes.find(n => n.type === 'buffer-source');
    const supplyTemp = bufNode
      ? (bufNode.data as BufferSourceData).bufferInitTemp
      : ((sourceNode?.data as SourceData)?.supplyTemp ?? 70);
    setHydraulicResult(solveHydraulics(nodes, edges, radiatorTemps, { supplyTemp }));
  }, [nodes, edges]);

  // Auto-solve hydraulics 400 ms after any network change
  useEffect(() => {
    if (solveTimerRef.current) clearTimeout(solveTimerRef.current);
    solveTimerRef.current = setTimeout(handleSolveHydraulics, 400);
    return () => { if (solveTimerRef.current) clearTimeout(solveTimerRef.current); };
  }, [handleSolveHydraulics]);

  const handleImport = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = ev => {
      const net = parseNetworkJSON(ev.target?.result as string);
      if (!net) { alert('Ungültige Netzwerk-Datei'); return; }
      setNodes(net.nodes as HydraNode[]);
      setEdges(net.edges as PipeEdgeData[]);
      if (net.globalParams) setGlobalParams(net.globalParams);
    };
    reader.readAsText(file);
    e.target.value = ''; // allow re-importing same file
  }, [setNodes, setEdges]);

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

  const handleRunSimulation = useCallback(() => {
    setSimRunning(true);
    // Defer to allow UI to update before blocking compute
    setTimeout(() => {
      const { result, truncated, error } = runSimulation(nodes, edges, globalParams);
      if (error) {
        alert(`Simulation-Fehler: ${error}`);
      } else {
        setSimResult(result);
        setSimTruncated(truncated);
        // Also show hydraulic result from first step
        if (result.length > 0) {
          const radiatorTemps = new Map(
            nodes.filter(n => n.type === 'radiator')
              .map(n => [n.id, (n.data as RadiatorData).roomStartTemp])
          );
          setHydraulicResult(solveHydraulics(nodes, edges, radiatorTemps));
        }
      }
      setSimRunning(false);
    }, 0);
  }, [nodes, edges, globalParams]);

  // When a timeline point is selected, override HydraulicsContext so ALL nodes/edges
  // automatically see the hydraulic state at that simulation step.
  const effectiveHydraulics = useMemo((): HydraulicResult | null => {
    if (selectedTimeIdx === null || !simResult) return hydraulicResult;
    const dp = simResult[selectedTimeIdx];
    if (!dp?.hydraulic) return hydraulicResult;
    const radiatorFlows: RadiatorFlow[] = dp.radiators.map(r => ({
      nodeId: r.nodeId,
      flowM3h: r.flowM3h,
      availablePressurePa: r.availablePressurePa,
      pressureDropPa: r.availablePressurePa,
      upstreamPipeCapWh: 0,
      returnTemp: r.returnTemp,
      heatW: r.heatW,
    }));
    return {
      radiatorFlows,
      edgeFlows: new Map(Object.entries(dp.hydraulic.edgeFlows)),
      edgePressureDrops: new Map(Object.entries(dp.hydraulic.edgePressureDrops)),
      nodePressures: new Map(Object.entries(dp.hydraulic.nodePressures)),
      nodeReturnTemps: new Map(Object.entries(dp.hydraulic.nodeReturnTemps)),
      totalFlowM3h: dp.totalFlowM3h,
      pumpPressurePa: dp.hydraulic.pumpPressurePa,
    };
  }, [selectedTimeIdx, simResult, hydraulicResult]);

  return (
    <HydraulicsContext.Provider value={effectiveHydraulics}>
      <SimTimelineContext.Provider value={{ point: selectedTimeIdx !== null && simResult ? simResult[selectedTimeIdx] ?? null : null }}>
        <div className="h-screen flex flex-col overflow-hidden bg-gray-100">
        {/* Header */}
        <header className="h-12 bg-blue-700 text-white flex items-center px-4 gap-3 shrink-0 shadow-md z-10">
          <span className="font-bold text-lg tracking-wide">HydrA-Sim</span>
          <span className="text-blue-300 text-xs hidden sm:block">
            Hydraulischer Abgleich – Simulation
          </span>
          <div className="ml-auto flex items-center gap-2">
            <button
              className="bg-indigo-500 hover:bg-indigo-400 text-white font-semibold px-3 py-1.5 rounded-lg text-sm transition-colors"
              onClick={handleSolveHydraulics}
              title="Hydraulischen Gleichgewichtszustand berechnen (ohne Zeitreihe)"
            >
              ⚖ Abgleich
            </button>
            <button
              disabled={simRunning}
              className="bg-green-500 hover:bg-green-400 disabled:opacity-60 text-white font-semibold px-3 py-1.5 rounded-lg text-sm transition-colors"
              onClick={handleRunSimulation}
            >
              {simRunning ? '⏳ Berechne…' : '▶ Simulation'}
            </button>
            <div className="border-l border-blue-500 pl-2 flex items-center gap-1.5">
              <button
                className="bg-blue-600 hover:bg-blue-500 text-white px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors"
                onClick={() => exportNetworkJSON(nodes, edges, globalParams)}
                title="Netzwerk als JSON speichern"
              >
                ↓ JSON
              </button>
              <button
                className="bg-blue-600 hover:bg-blue-500 text-white px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors"
                onClick={() => fileInputRef.current?.click()}
                title="Netzwerk aus JSON laden"
              >
                ↑ JSON
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json"
                className="hidden"
                onChange={handleImport}
              />
            </div>
          </div>
        </header>

        {/* Hydraulic result banner */}
        {hydraulicResult && (
          <div className={`px-4 py-1.5 text-xs flex items-center gap-3 flex-wrap shrink-0 ${
            hydraulicResult.error
              ? 'bg-red-100 text-red-700 border-b border-red-200'
              : 'bg-indigo-50 text-indigo-700 border-b border-indigo-200'
          }`}>
            {hydraulicResult.error ? (
              <span>⚠ {hydraulicResult.error}</span>
            ) : (
              <>
                <span className="font-semibold">Hydraulik (t=0)</span>
                <span>Pumpe: {(hydraulicResult.pumpPressurePa / 1000).toFixed(2)} kPa</span>
                <span>Gesamt: {hydraulicResult.totalFlowM3h.toFixed(3)} m³/h</span>
                {hydraulicResult.radiatorFlows.map(r => {
                  const n = nodes.find(x => x.id === r.nodeId);
                  const lbl = n ? (n.data as RadiatorData).label : r.nodeId;
                  return (
                    <span key={r.nodeId} className="bg-indigo-100 rounded px-1">
                      {lbl}: {r.flowM3h.toFixed(3)} m³/h
                    </span>
                  );
                })}
              </>
            )}
            <button className="ml-auto text-gray-400 hover:text-gray-600" onClick={() => setHydraulicResult(null)}>✕</button>
          </div>
        )}

        {/* Main area */}
        <div className="flex flex-1 overflow-hidden min-h-0">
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

        {simResult && (
          <Charts
            result={simResult}
            truncated={simTruncated}
            selectedTimeIdx={selectedTimeIdx}
            onTimeSelect={idx => setSelectedTimeIdx(idx < 0 ? null : idx)}
            onClose={() => { setSimResult(null); setSelectedTimeIdx(null); }}
          />
        )}
      </div>
    </SimTimelineContext.Provider>
    </HydraulicsContext.Provider>
  );
}

export default function App() {
  return (
    <ReactFlowProvider>
      <FlowApp />
    </ReactFlowProvider>
  );
}
