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
  useUpdateNodeInternals,
  ConnectionMode,
  type Connection,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';

import { SourceNode } from './components/nodes/SourceNode';
import { PumpNode } from './components/nodes/PumpNode';
import { TeeNode } from './components/nodes/TeeNode';
import { RadiatorNode } from './components/nodes/RadiatorNode';
import { BufferSourceNode, BufferNode } from './components/nodes/BufferSourceNode';
import { HeatGeneratorNode } from './components/nodes/HeatGeneratorNode';
import { FlowBypassNode } from './components/nodes/FlowBypassNode';
import { PipeEdge } from './components/edges/PipeEdge';
import { Toolbar } from './components/Toolbar';
import { PropertiesPanel } from './components/PropertiesPanel';
import { Charts } from './components/Charts';
import { HydraulicsReport } from './components/HydraulicsReport';
import { HydraulicsContext } from './context/HydraulicsContext';
import { SimTimelineContext } from './context/SimTimelineContext';
import { TopologyContext } from './context/TopologyContext';import { solveHydraulics, type HydraulicResult } from './engine/hydraulics';
import { discoverTopology } from './engine/topology';
import { runSimulation, type SimulationResult, type EnergyBalance } from './engine/simulation';
import { computeRadiatorHeat } from './engine/thermodynamics';
import type { RadiatorFlow } from './engine/hydraulics';
import { exportNetworkJSON, parseNetworkJSON, encodeStateToUrl, decodeStateFromUrl, getShareLink, getStateFromUrlHash, migrateNetwork } from './utils/export';
import type { NetworkExport } from './utils/export';
import { exampleProjects } from './utils/examples';
import { formatPressure } from './utils/units';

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
  type BufferData,
  type KvsSnapshot,
} from './types';

const nodeTypes = {
  source: SourceNode,
  pump: PumpNode,
  tee: TeeNode,
  radiator: RadiatorNode,
  'buffer-source': BufferSourceNode,
  'buffer': BufferNode,
  'heat-generator': HeatGeneratorNode,
  'flow-bypass': FlowBypassNode,
};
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
    data: { label: 'Pumpe', mode: 'constant-pressure', constantPressure: 5000, constantFlow: 0.5, maxHead: 6, maxPower: 40 },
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
    timeStep: 30,
    valveActuatorTime: 600,
    designSupplyTemp: 55,
    kvsMaxDpRadiator: 10000,
    kvsMaxFlowRadiator: 0.5,
    kvsMinSpread: 3,
    externalHeatSources: [],
  });
  const [hydraulicResult, setHydraulicResult] = useState<HydraulicResult | null>(null);
  const [simResult, setSimResult] = useState<SimulationResult | null>(null);
  const [simBalance, setSimBalance] = useState<EnergyBalance | null>(null);
  const [simTruncated, setSimTruncated] = useState(false);
  const [simRunning, setSimRunning] = useState(false);
  const [selectedTimeIdx, setSelectedTimeIdx] = useState<number | null>(null);
  // Panelhöhe der Ergebnisansicht (per Ziehgriff veränderbar, wird gemerkt)
  const [chartHeight, setChartHeight] = useState<number>(() => {
    const saved = typeof localStorage !== 'undefined' ? Number(localStorage.getItem('hydra.chartHeight')) : NaN;
    return Number.isFinite(saved) && saved > 150 ? saved : 424;
  });
  const [chartsExpanded, setChartsExpanded] = useState(false);
  const [showHydraulicsReport, setShowHydraulicsReport] = useState(false);
  // Projektname: Titelleiste + Projektdatei
  const [projectName, setProjectName] = useState('Unbenanntes Projekt');
  useEffect(() => {
    document.title = projectName.trim() ? `${projectName} – HydrA-Sim` : 'HydrA-Sim';
  }, [projectName]);
  useEffect(() => { localStorage.setItem('hydra.chartHeight', String(chartHeight)); }, [chartHeight]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const solveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /**
   * Netzwerk in den Editor übernehmen (JSON-Import, Beispielprojekt, Share-Link).
   * Migriert Altnetze, übernimmt den Projektnamen und verwirft alte Ergebnisse.
   */
  const applyNetwork = useCallback((net: NetworkExport) => {
    const migrated = migrateNetwork(net.nodes as HydraNode[], net.edges as PipeEdgeData[]);
    setNodes(migrated.nodes);
    setEdges(migrated.edges);
    if (net.globalParams) setGlobalParams(prev => {
      // Build a "Basis" snapshot from the loaded network's radiator kVs values
      const basisValues: Record<string, number> = {};
      for (const node of migrated.nodes) {
        if (node.type === 'radiator') basisValues[node.id] = (node.data as RadiatorData).kVs;
      }
      const basisSnapshot: KvsSnapshot = { id: 'kvs-basis', name: 'Basis (geladen)', values: basisValues };
      // Keep user's custom snapshots (excluding any previous Basis), add the new Basis
      const userSnapshots = (prev.kvsSnapshots ?? []).filter(s => s.id !== 'kvs-basis');
      const loadedSnapshots = (net.globalParams.kvsSnapshots ?? []).filter(s => s.id !== 'kvs-basis');
      return {
        ...prev,
        ...net.globalParams,
        designSupplyTemp: net.globalParams.designSupplyTemp ?? prev.designSupplyTemp,
        kvsMaxDpRadiator: net.globalParams.kvsMaxDpRadiator ?? prev.kvsMaxDpRadiator,
        kvsMaxFlowRadiator: net.globalParams.kvsMaxFlowRadiator ?? prev.kvsMaxFlowRadiator,
        kvsMinSpread: net.globalParams.kvsMinSpread ?? prev.kvsMinSpread,
        externalHeatSources: net.globalParams.externalHeatSources ?? prev.externalHeatSources,
        kvsSnapshots: [basisSnapshot, ...loadedSnapshots, ...userSnapshots],
      };
    });
    if (net.name?.trim()) setProjectName(net.name.trim());
    // Ergebnisse gehören zum vorherigen Netz
    setSimResult(null); setSimBalance(null); setSimTruncated(false); setSelectedTimeIdx(null);
  }, [setNodes, setEdges, setGlobalParams]);

  // Load state from URL hash on mount
  useEffect(() => {
    const encodedState = getStateFromUrlHash();
    if (!encodedState) return;
    decodeStateFromUrl(encodedState).then(net => { if (net) applyNetwork(net); });
  }, [applyNetwork]);

  const handleSolveHydraulics = useCallback(() => {
    const radiatorTemps = new Map(
      nodes.filter(n => n.type === 'radiator')
        .map(n => [n.id, (n.data as RadiatorData).roomStartTemp])
    );
    const sourceNode    = nodes.find(n => n.type === 'source');
    const legacyBufNode = nodes.find(n => n.type === 'buffer-source');
    const newBufNode    = nodes.find(n => n.type === 'buffer');
    const genNode       = nodes.find(n => n.type === 'heat-generator');
    const supplyTemp = legacyBufNode
      ? (legacyBufNode.data as BufferSourceData).bufferInitTemp
      : newBufNode
      ? (newBufNode.data as BufferData).bufferInitTemp
      : ((sourceNode?.data as SourceData)?.supplyTemp ?? globalParams.designSupplyTemp ?? 70);
    // Pass flow only for flow-based pump modes; pressure modes compute Q inside the solver
    const genPumpMode = (genNode?.data as any)?.pumpMode as string | undefined;
    const isGenPressureMode = genPumpMode === 'constant-pressure' || genPumpMode === 'proportional-pressure';
    const generatorFlow = (genNode && !isGenPressureMode) ? ((genNode.data as any).pumpConstantFlow ?? 0.5) : undefined;
    setHydraulicResult({ ...solveHydraulics(nodes, edges, radiatorTemps, { supplyTemp, generatorFlow }), outsideTemp: globalParams.outsideTemp, supplyTempUsed: supplyTemp });
    setShowHydraulicsReport(true);
  }, [nodes, edges, globalParams.designSupplyTemp, globalParams.outsideTemp]);

  const handleCreateKvsSnapshot = useCallback((name: string) => {
    const values: Record<string, number> = {};
    for (const node of nodes) {
      if (node.type === 'radiator') values[node.id] = (node.data as RadiatorData).kVs;
    }
    const snapshot: KvsSnapshot = { id: `kvs-${Date.now()}`, name, values };
    setGlobalParams(prev => ({ ...prev, kvsSnapshots: [...(prev.kvsSnapshots ?? []), snapshot] }));
  }, [nodes]);

  const handleApplyKvsSnapshot = useCallback((values: Record<string, number>) => {
    setNodes(prev => prev.map(node =>
      node.type === 'radiator' && values[node.id] != null
        ? { ...node, data: { ...node.data, kVs: values[node.id] } }
        : node
    ));
  }, [setNodes]);

  // Auto-Solve nur bei **relevanten** Netzänderungen anstoßen.
  // Eine reine Auswahländerung soll keinen Abgleich auslösen: sonst rendert die
  // Applikation nach jedem Klick unnötig neu (und Klicks können verloren gehen).
  const solveSignature = useMemo(() => JSON.stringify({
    n: nodes.map(n => ({ id: n.id, t: n.type, d: n.data, p: [n.position.x, n.position.y] })),
    e: edges.map(e => ({ id: e.id, s: e.source, sh: e.sourceHandle, t: e.target, th: e.targetHandle, d: e.data })),
    dst: globalParams.designSupplyTemp,
  }), [nodes, edges, globalParams.designSupplyTemp]);

  const solveRef = useRef(handleSolveHydraulics);
  useEffect(() => { solveRef.current = handleSolveHydraulics; }, [handleSolveHydraulics]);

  useEffect(() => {
    if (solveTimerRef.current) clearTimeout(solveTimerRef.current);
    solveTimerRef.current = setTimeout(() => solveRef.current(), 400);
    return () => { if (solveTimerRef.current) clearTimeout(solveTimerRef.current); };
  }, [solveSignature]);

  const handleImport = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = ev => {
      const net = parseNetworkJSON(ev.target?.result as string);
      if (!net) { alert('Ungültige Netzwerk-Datei'); return; }
      applyNetwork(net);
    };
    reader.readAsText(file);
    e.target.value = ''; // allow re-importing same file
  }, [applyNetwork]);

  /** Beispielprojekt aus dem Ordner `examples/` laden (Build-Zeit-Liste). */
  const handleLoadExample = useCallback((file: string) => {
    const example = exampleProjects.find(e => e.file === file);
    if (example) applyNetwork(example.net);
  }, [applyNetwork]);

  const { screenToFlowPosition } = useReactFlow();

  /**
   * Auswahl bereits beim **Drücken** setzen.
   *
   * React Flow wählt einen Knoten bei `nodeDragThreshold > 0` über das
   * `click`-Ereignis aus. Geht dieses verloren – etwa wenn während des Drückens
   * neu gerendert wird und Maus-Down/-Up nicht auf demselben Element landen –
   * bleibt der zuvor gewählte Knoten markiert. Deshalb setzen wir die Auswahl
   * zusätzlich selbst, unabhängig davon, ob ein `click` entsteht.
   */
  const handleSelectOnPointerDown = useCallback((e: React.PointerEvent) => {
    if (e.button !== 0) return;                        // nur linke Maustaste
    if (e.shiftKey || e.ctrlKey || e.metaKey) return;  // Mehrfachauswahl → React Flow
    const el = e.target as HTMLElement | null;
    if (!el || typeof el.closest !== 'function') return;
    // Bedienelemente im Knoten (Schalter, Eingaben, Anschlüsse) nicht übersteuern
    if (el.closest('input, textarea, select, button, .nodrag, .react-flow__handle')) return;

    const nodeId = (el.closest('.react-flow__node') as HTMLElement | null)?.getAttribute('data-id') ?? null;
    const edgeId = (el.closest('.react-flow__edge') as HTMLElement | null)?.getAttribute('data-id') ?? null;
    if (!nodeId && !edgeId) return;                    // Pane/Viewport: React Flow übernimmt

    setNodes(ns => {
      const next = ns.map(n => (n.selected === (n.id === nodeId) ? n : ({ ...n, selected: n.id === nodeId } as HydraNode)));
      return next.some((n, i) => n !== ns[i]) ? next : ns;
    });
    setEdges(es => {
      const next = es.map(x => (x.selected === (x.id === edgeId) ? x : ({ ...x, selected: x.id === edgeId } as PipeEdgeData)));
      return next.some((x, i) => x !== es[i]) ? next : es;
    });
  }, [setNodes, setEdges]);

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

  const handleComputeKvs = useCallback(() => {
    const radiatorNodes = nodes.filter(n => n.type === 'radiator');
    if (radiatorNodes.length === 0) return;

    const sourceNode = nodes.find(n => n.type === 'source');
    const bufNode = nodes.find(n => n.type === 'buffer-source');
    const supplyTemp = bufNode
      ? (bufNode.data as BufferSourceData).bufferInitTemp
      : ((sourceNode?.data as SourceData)?.supplyTemp ?? 70);

    const radiatorTemps = new Map(
      radiatorNodes.map(n => [n.id, (n.data as RadiatorData).roomStartTemp])
    );
    const hydraulics = solveHydraulics(nodes, edges, radiatorTemps, { supplyTemp });
    if (hydraulics.error) { alert(`Hydraulik-Fehler: ${hydraulics.error}`); return; }

    const { kvsMaxDpRadiator, kvsMaxFlowRadiator, kvsMinSpread } = globalParams;

    // Find flow [m³/h] that produces a target heat output at given conditions (bisection)
    const flowForHeat = (heatTarget: number, T_VL: number, T_room: number, P_nom: number, exponent?: number): number => {
      if (heatTarget <= 0) return 0;
      let lo = 0, hi = 50;
      for (let i = 0; i < 60; i++) {
        const mid = (lo + hi) / 2;
        if (computeRadiatorHeat(mid, T_VL, T_room, P_nom, exponent).heatW < heatTarget) lo = mid; else hi = mid;
        if (hi - lo < 1e-6) break;
      }
      return (lo + hi) / 2;
    };

    // Find max flow [m³/h] where spread (T_VL - T_RL) equals minSpread (bisection)
    const flowForMinSpread = (minSpread: number, T_VL: number, T_room: number, P_nom: number, exponent?: number): number => {
      const spread = (flow: number) => T_VL - computeRadiatorHeat(flow, T_VL, T_room, P_nom, exponent).returnTemp;
      if (spread(1e-4) <= minSpread) return 1e-4;
      let lo = 1e-4, hi = 50;
      for (let i = 0; i < 60; i++) {
        const mid = (lo + hi) / 2;
        if (spread(mid) > minSpread) lo = mid; else hi = mid;
        if (hi - lo < 1e-6) break;
      }
      return (lo + hi) / 2;
    };

    setNodes(ns => ns.map(n => {
      if (n.type !== 'radiator') return n;
      const d = n.data as RadiatorData;
      const radFlow = hydraulics.radiatorFlows.find(r => r.nodeId === n.id);
      const dpAvail = radFlow?.availablePressurePa ?? 0;
      if (dpAvail <= 0) return n;

      const Q_req = d.roomHeatLoss * Math.max(0, d.targetTemp - globalParams.outsideTemp);
      if (Q_req <= 0) return n;

      // Flow required at 50%-open valve to deliver Q_req at design steady state
      const flow_req = flowForHeat(Q_req, supplyTemp, d.targetTemp, d.nominalPower, d.exponent as number | undefined);
      const sqrtDp = Math.sqrt(dpAvail / 1e5); // sqrt(dp [bar])

      // Nominal kVs: at pos=0.5, kVs = flow_req / (0.5 * sqrt(dp))
      let kVs = flow_req / (0.5 * sqrtDp);

      // Lower bound: kVs must be large enough so valve ΔP ≤ kvsMaxDpRadiator
      const kVs_min = flow_req / (0.5 * Math.sqrt(kvsMaxDpRadiator / 1e5));

      // Upper bound from max flow: at 100% open, flow ≤ kvsMaxFlowRadiator
      const kVs_maxFlow = kvsMaxFlowRadiator / sqrtDp;

      // Upper bound from min spread: at 100% open, spread ≥ kvsMinSpread
      const flow_minSpread = flowForMinSpread(kvsMinSpread, supplyTemp, d.targetTemp, d.nominalPower, d.exponent as number | undefined);
      const kVs_maxSpread = flow_minSpread / sqrtDp;

      const kVs_max = Math.min(kVs_maxFlow, kVs_maxSpread);
      kVs = Math.max(kVs_min, Math.min(kVs, kVs_max));
      kVs = Math.round(kVs * 1000) / 1000; // round to 3 decimal places

      return { ...n, data: { ...n.data, kVs } } as typeof n;
    }));
  }, [nodes, edges, globalParams, setNodes]);

  const handleRunSimulation = useCallback(() => {
    setSimRunning(true);
    // Defer to allow UI to update before blocking compute
    setTimeout(() => {
      const { result, truncated, error, balance } = runSimulation(nodes, edges, globalParams);
      if (error) {
        alert(`Simulation-Fehler: ${error}`);
      } else {
        setSimResult(result);
        setSimBalance(balance ?? null);
        setSimTruncated(truncated);
        // Auto-select first data point to show initial state correctly
        setSelectedTimeIdx(0);
        // Also show hydraulic result from first step
        if (result.length > 0) {
          const radiatorTemps = new Map(
            nodes.filter(n => n.type === 'radiator')
              .map(n => [n.id, (n.data as RadiatorData).roomStartTemp])
          );
          const legBuf = nodes.find(n => n.type === 'buffer-source');
          const newBuf = nodes.find(n => n.type === 'buffer');
          const src = nodes.find(n => n.type === 'source');
          const initSupplyTemp = legBuf
            ? (legBuf.data as BufferSourceData).bufferInitTemp
            : newBuf
            ? (newBuf.data as BufferData).bufferInitTemp
            : ((src?.data as SourceData)?.supplyTemp ?? globalParams.designSupplyTemp ?? 70);
          setHydraulicResult({ ...solveHydraulics(nodes, edges, radiatorTemps), outsideTemp: globalParams.outsideTemp, supplyTempUsed: initSupplyTemp });
        }
      }
      setSimRunning(false);
    }, 0);
  }, [nodes, edges, globalParams]);

  const handleGenerateShareLink = useCallback(async () => {
    const payload: NetworkExport = { version: 1 as const, name: projectName, nodes, edges, globalParams };
    try {
      const encoded = await encodeStateToUrl(payload);
      const shareLink = getShareLink(encoded);
      // Copy to clipboard and show feedback
      await navigator.clipboard.writeText(shareLink);
      alert('Link in die Zwischenablage kopiert!');
    } catch (err) {
      console.error('Fehler beim Generieren des Share-Links:', err);
      alert('Fehler beim Generieren des Share-Links');
    }
  }, [nodes, edges, globalParams, projectName]);

  // Topologie (Rollen der Leitungen, Ketten, Warnungen) – Basis für die
  // Darstellung von Vor-/Rücklauf und für Verdrahtungswarnungen.
  const topology = useMemo(() => discoverTopology(nodes, edges), [nodes, edges]);

  // React Flow misst die Anschlüsse (Handles) eines Knotens und merkt sich deren
  // Positionen. Ändert sich der Anschluss-Satz – z. B. beim Umschalten der
  // Puffer-Topologie oder bei neu hinzugefügten Knoten – muss neu gemessen
  // werden. Sonst findet der Verbindungsstart die Handle-ID nicht und bricht
  // still ab (keine Verbindungslinie trotz Fadenkreuz-Cursor).
  const updateNodeInternals = useUpdateNodeInternals();
  const handleSignature = useMemo(
    () => nodes.map(n => `${n.id}:${String((n.data as Record<string, unknown>)?.topology ?? '')}`).join('|'),
    [nodes]
  );
  useEffect(() => {
    for (const n of nodes) updateNodeInternals(n.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handleSignature]);

  // When a timeline point is selected, override HydraulicsContext so ALL nodes/edges
  // automatically see the hydraulic state at that simulation step.
  const effectiveHydraulics = useMemo((): HydraulicResult | null => {
    // Außentemperatur wird live aus den globalen Parametern übernommen: sie
    // verändert nur die Gleichgewichtstemperatur (T∞), nicht die Hydraulik,
    // deshalb genügt hier ein Nachführen statt eines erneuten Abgleichs.
    if (selectedTimeIdx === null || !simResult) {
      if (!hydraulicResult || hydraulicResult.outsideTemp === globalParams.outsideTemp) return hydraulicResult;
      return { ...hydraulicResult, outsideTemp: globalParams.outsideTemp };
    }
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
      junctionPressureLosses: new Map(),
      outsideTemp: globalParams.outsideTemp,
      supplyTempUsed: hydraulicResult?.supplyTempUsed,
      totalFlowM3h: dp.totalFlowM3h,
      pumpPressurePa: dp.hydraulic.pumpPressurePa,
    };
  }, [selectedTimeIdx, simResult, hydraulicResult, globalParams.outsideTemp]);

  // Kontextwert nur bei echter Auswahländerung neu erzeugen (sonst rendern alle
  // Knoten bei jedem Ziehen eines Knotens neu).
  const timelineValue = useMemo(
    () => ({ point: selectedTimeIdx !== null && simResult ? simResult[selectedTimeIdx] ?? null : null }),
    [selectedTimeIdx, simResult]
  );

  // Stable Identität: verhindert Neu-Rendern von Canvas UND Charts bei jedem Tastendruck
  const handleTimeSelect = useCallback((idx: number) => {
    setSelectedTimeIdx(idx < 0 ? null : idx);
  }, []);
  const handleCloseCharts = useCallback(() => {
    setSimResult(null); setSelectedTimeIdx(null); setSimBalance(null);
  }, []);

  return (
    <TopologyContext.Provider value={topology}>
    <HydraulicsContext.Provider value={effectiveHydraulics}>
      <SimTimelineContext.Provider value={timelineValue}>
        <div className="h-screen flex flex-col overflow-hidden bg-gray-100">
        {/* Header */}
        <header className="h-12 bg-blue-700 text-white flex items-center px-4 gap-3 shrink-0 shadow-md z-10">
          <span className="font-bold text-lg tracking-wide shrink-0">HydrA-Sim</span>
          <input
            value={projectName}
            onChange={e => setProjectName(e.target.value)}
            onBlur={() => { if (!projectName.trim()) setProjectName('Unbenanntes Projekt'); }}
            aria-label="Projektname"
            title="Projektname – wird in der Titelleiste angezeigt und in der Projektdatei gespeichert"
            className="w-64 max-w-[30vw] bg-blue-800/40 hover:bg-blue-800/70 focus:bg-blue-800 border border-transparent hover:border-blue-400 focus:border-blue-300 rounded px-2 py-1 text-sm font-semibold placeholder-blue-300 focus:outline-none"
            placeholder="Projektname"
          />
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
              <select
                value=""
                onChange={e => { const f = e.target.value; if (f) handleLoadExample(f); }}
                title="Beispielprojekt aus dem Ordner examples/ laden"
                className="nodrag bg-blue-600 hover:bg-blue-500 text-white px-2 py-1.5 rounded-lg text-xs font-medium cursor-pointer max-w-[170px]"
              >
                <option value="">📂 Beispiel laden …</option>
                {exampleProjects.map(ex => (
                  <option key={ex.file} value={ex.file}>{ex.name}</option>
                ))}
              </select>
              <button
                className="bg-blue-600 hover:bg-blue-500 text-white px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors"
                onClick={() => exportNetworkJSON(nodes, edges, globalParams, projectName)}
                title="Projekt als JSON speichern"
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
                <span>Pumpe: {formatPressure(hydraulicResult.pumpPressurePa)}</span>
                <span>Gesamt: {hydraulicResult.totalFlowM3h.toFixed(3)} m³/h</span>
                <button
                  className="px-2 py-0.5 rounded bg-indigo-100 hover:bg-indigo-200 text-indigo-700 font-medium transition-colors"
                  onClick={() => setShowHydraulicsReport(v => !v)}
                >
                  {showHydraulicsReport ? '▲ Tabelle' : '▼ Tabelle'}
                </button>
              </>
            )}
            <button className="ml-auto text-gray-400 hover:text-gray-600" onClick={() => { setHydraulicResult(null); setShowHydraulicsReport(false); }}>✕</button>
          </div>
        )}

        {/* Main area */}
        <div className="flex flex-1 overflow-hidden min-h-0">
          <Toolbar
            globalParams={globalParams}
            onUpdateGlobal={p => setGlobalParams(prev => ({ ...prev, ...p }))}
            onComputeKvs={handleComputeKvs}
            onGenerateShareLink={handleGenerateShareLink}
            onCreateKvsSnapshot={handleCreateKvsSnapshot}
            onApplyKvsSnapshot={handleApplyKvsSnapshot}
          />

          <div className="flex-1 relative" onDragOver={onDragOver} onDrop={onDrop} onPointerDownCapture={handleSelectOnPointerDown}>
            <ReactFlow
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onConnect={onConnect}
              connectionMode={ConnectionMode.Loose}
              zoomOnDoubleClick={false}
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
            supplyTemp={
              nodes.find(n => n.type === 'buffer-source')
                ? (nodes.find(n => n.type === 'buffer-source')!.data as BufferSourceData).bufferInitTemp
                : nodes.find(n => n.type === 'buffer')
                ? (nodes.find(n => n.type === 'buffer')!.data as BufferData).bufferInitTemp
                : ((nodes.find(n => n.type === 'source')?.data as SourceData)?.supplyTemp ?? globalParams.designSupplyTemp ?? 70)
            }
            outsideTemp={globalParams.outsideTemp}
            globalParams={globalParams}
            allNodes={nodes}
          />
        </div>

        {showHydraulicsReport && hydraulicResult && !hydraulicResult.error && (
          <HydraulicsReport
            hydraulicResult={hydraulicResult}
            nodes={nodes}
            globalParams={globalParams}
            onClose={() => setShowHydraulicsReport(false)}
          />
        )}
        {simResult && (
          <Charts
            result={simResult}
            truncated={simTruncated}
            selectedTimeIdx={selectedTimeIdx}
            onTimeSelect={handleTimeSelect}
            onClose={handleCloseCharts}
            nodes={nodes}
            globalParams={globalParams}
            balance={simBalance}
            height={chartHeight}
            onResize={setChartHeight}
            expanded={chartsExpanded}
            onToggleExpanded={() => setChartsExpanded(e => !e)}
          />
        )}
      </div>
    </SimTimelineContext.Provider>
    </HydraulicsContext.Provider>
    </TopologyContext.Provider>
  );
}

export default function App() {
  return (
    <ReactFlowProvider>
      <FlowApp />
    </ReactFlowProvider>
  );
}
