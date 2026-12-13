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
import { MixerNode } from './components/nodes/MixerNode';
import { BufferNode } from './components/nodes/BufferNode';
import { HeatGeneratorNode } from './components/nodes/HeatGeneratorNode';
import { FlowBypassNode } from './components/nodes/FlowBypassNode';
import { PipeEdge } from './components/edges/PipeEdge';
import { Toolbar } from './components/Toolbar';
import { PropertiesPanel } from './components/PropertiesPanel';
import { Charts } from './components/Charts';
import { HydraulicsReport } from './components/HydraulicsReport';
import { StorageModal } from './components/StorageModal';
import { HydraulicsContext } from './context/HydraulicsContext';
import { SimTimelineContext } from './context/SimTimelineContext';
import { TopologyContext } from './context/TopologyContext';import { solveHydraulics, type HydraulicResult } from './engine/hydraulics';
import { discoverTopology } from './engine/topology';
import { runSimulation, type SimulationResult, type EnergyBalance } from './engine/simulation';
import { designStateRoomTemps, designValvePresets, resolveSupplyTemp } from './engine/valveDesign';
import { PrintReport } from './components/PrintReport';
import { simulationInputKey } from './engine/simulationSummary';
import { updateEmitterInRoom } from './engine/rooms';
import type { RadiatorFlow, MixerResult } from './engine/hydraulics';
import { exportNetworkJSON, parseNetworkJSON, encodeStateToUrl, decodeStateFromUrl, getShareLink, getStateFromUrlHash } from './utils/export';
import type { NetworkExport } from './utils/export';
import { migrateNetwork } from './utils/migrate';
import { exampleProjects } from './utils/examples';
import standardProjectJson from '../examples/hydra-sim-standardprojekt.json';
import { formatPressure } from './utils/units';
import { applyValveSettings, collectValveSettings } from './utils/valveSnapshots';
import { useCanvasPinch } from './components/useCanvasPinch';
import {
  addVersion, deleteProject as deleteStoredProject, deleteVersion as deleteStoredVersion,
  readProjects, writeProjects, type StoredProject, type StoredVersion,
} from './utils/localStore';

import {
  createDefaultNode,
  type HydraNode,
  type PipeEdgeData,
  type HydraNodeKind,
  type GlobalParams,
  type PipeData,
  type RadiatorData,
  type KvsSnapshot,
} from './types';

const nodeTypes = {
  source: SourceNode,
  pump: PumpNode,
  tee: TeeNode,
  radiator: RadiatorNode,
  'buffer': BufferNode,
  'heat-generator': HeatGeneratorNode,
  'flow-bypass': FlowBypassNode,
  mixer: MixerNode,
};
const edgeTypes = { pipe: PipeEdge };

/**
 * Startprojekt der Anwendung: `examples/hydra-sim-standardprojekt.json`.
 *
 * Das Netz, die globalen Parameter (u. a. Außentemperatur) und der Projektname
 * stammen aus dieser Datei – die Anwendung startet also mit dem
 * Standardprojekt, und das Beispiel ist nur an einer Stelle gepflegt.
 */
const standardProject = migrateNetwork(standardProjectJson as unknown as NetworkExport);
const initialNodes: HydraNode[] = standardProject.nodes;
const initialEdges: PipeEdgeData[] = standardProject.edges;
const initialGlobalParams: GlobalParams = standardProject.globalParams;
const initialProjectName = standardProject.name?.trim() || 'Unbenanntes Projekt';

/** Zoomgrenzen der Zeichenfläche (React Flow und Zwei-Finger-Geste). */
const MIN_ZOOM = 0.3;
const MAX_ZOOM = 2;

function FlowApp() {
  const [nodes, setNodes, onNodesChange] = useNodesState<HydraNode>(initialNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<PipeEdgeData>(initialEdges);
  const [globalParams, setGlobalParams] = useState<GlobalParams>(initialGlobalParams);
  const [hydraulicResult, setHydraulicResult] = useState<HydraulicResult | null>(null);
  const [simResult, setSimResult] = useState<SimulationResult | null>(null);
  const [simBalance, setSimBalance] = useState<EnergyBalance | null>(null);
  const [simTruncated, setSimTruncated] = useState(false);
  /** Zeitpunkt und Eingabe-Kennung des letzten Laufs (Druckbericht: „noch aktuell?“). */
  const [simRunInfo, setSimRunInfo] = useState<{ at: Date; inputKey: string } | null>(null);
  const [simRunning, setSimRunning] = useState(false);
  const [selectedTimeIdx, setSelectedTimeIdx] = useState<number | null>(null);
  // Panelhöhe der Ergebnisansicht (per Ziehgriff veränderbar, wird gemerkt)
  const [chartHeight, setChartHeight] = useState<number>(() => {
    const saved = typeof localStorage !== 'undefined' ? Number(localStorage.getItem('hydra.chartHeight')) : NaN;
    return Number.isFinite(saved) && saved > 150 ? saved : 424;
  });
  const [chartsExpanded, setChartsExpanded] = useState(false);
  const [showHydraulicsReport, setShowHydraulicsReport] = useState(false);
  // Lokal gespeicherte Projekte (mit Versionen) – Quelle: Local Storage
  const [projects, setProjects] = useState<StoredProject[]>(() => readProjects());
  // Projekt, an das beim Speichern eine neue Version angehängt wird
  const [currentProjectId, setCurrentProjectId] = useState<string | undefined>(undefined);
  const [showStorageModal, setShowStorageModal] = useState(false);
  // Projektname: Titelleiste + Projektdatei
  const [projectName, setProjectName] = useState(initialProjectName);
  const [showPrint, setShowPrint] = useState(false);
  useEffect(() => {
    document.title = projectName.trim() ? `${projectName} – HydrA-Sim` : 'HydrA-Sim';
  }, [projectName]);
  useEffect(() => { localStorage.setItem('hydra.chartHeight', String(chartHeight)); }, [chartHeight]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const solveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /**
   * Netzwerk in den Editor übernehmen (JSON-Import, Beispielprojekt, Share-Link,
   * lokal gespeicherte Version). Übernimmt den Projektnamen und verwirft alte
   * Ergebnisse.
   */
  const applyNetwork = useCallback((loaded: NetworkExport) => {
    // Ältere Datenstände (z. B. frühere Ventileinsatz-IDs) angleichen
    const net = migrateNetwork(loaded);
    const nextNodes = net.nodes as HydraNode[];
    const nextEdges = net.edges as PipeEdgeData[];
    setNodes(nextNodes);
    setEdges(nextEdges);
    if (net.globalParams) setGlobalParams(prev => {
      // „Basis"-Snapshot aus dem geladenen Netz (Zieltemperatur, Ventileinsatz,
      // kV-Wert und Voreinstellung jedes Heizkörpers)
      const basisSnapshot: KvsSnapshot = { id: 'kvs-basis', name: 'Basis (geladen)', settings: collectValveSettings(nextNodes) };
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
    // Fremdes Netz ⇒ keine Zuordnung zu einem gespeicherten Projekt
    setCurrentProjectId(undefined);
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
    // Auslegungszustand: Räume bei Soll − Regelabweichung (Ventile offen)
    const radiatorTemps = designStateRoomTemps(nodes, globalParams);
    const genNode       = nodes.find(n => n.type === 'heat-generator');
    const supplyTemp = resolveSupplyTemp(nodes, globalParams);
    // Pass flow only for flow-based pump modes; pressure modes compute Q inside the solver
    const genPumpMode = (genNode?.data as any)?.pumpMode as string | undefined;
    const isGenPressureMode = genPumpMode === 'constant-pressure' || genPumpMode === 'proportional-pressure';
    const generatorFlow = (genNode && !isGenPressureMode) ? ((genNode.data as any).pumpConstantFlow ?? 0.5) : undefined;
    setHydraulicResult({ ...solveHydraulics(nodes, edges, radiatorTemps, { supplyTemp, generatorFlow }), outsideTemp: globalParams.outsideTemp, supplyTempUsed: supplyTemp });
    setShowHydraulicsReport(true);
  }, [nodes, edges, globalParams]);

  const handleCreateKvsSnapshot = useCallback((name: string) => {
    const snapshot: KvsSnapshot = {
      id: `kvs-${Date.now()}`, name, settings: collectValveSettings(nodes),
    };
    setGlobalParams(prev => ({ ...prev, kvsSnapshots: [...(prev.kvsSnapshots ?? []), snapshot] }));
  }, [nodes]);

  const handleApplyKvsSnapshot = useCallback((snapshot: KvsSnapshot) => {
    setNodes(prev => applyValveSettings(prev, snapshot));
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
  const canvasRef = useRef<HTMLDivElement>(null);
  useCanvasPinch(canvasRef, MIN_ZOOM, MAX_ZOOM);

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
    if (!e.isPrimary) return;                          // zweiter Finger (Zoom-Geste) wählt nichts aus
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
      // Heizflächen eines Raums teilen sich die Raumdaten (engine/rooms.ts)
      setNodes(ns => updateEmitterInRoom(ns, id, partial));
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

  /**
   * Zielauslegung: bestimmt für jeden Heizkörper den Ventileinsatz und die
   * Voreinstellung für die eingestellte Auslegungs-Regeldifferenz
   * (`globalParams.kvsDesignDeviationK`, Standard 2 K). Die Rechenlogik liegt in
   * `engine/valveDesign.ts` und ist dort durch Tests abgedeckt.
   */
  const handleComputeKvs = useCallback(() => {
    const { results, balancing, error } = designValvePresets(nodes, edges, globalParams);
    if (error) { alert(`Hydraulik-Fehler: ${error}`); return; }
    if (results.length === 0 && balancing.length === 0) return;

    const byId = new Map(results.map(r => [r.nodeId, r]));
    setNodes(ns => ns.map(n => {
      const r = byId.get(n.id);
      if (!r) return n;
      const d = n.data as RadiatorData;
      const lockshield = r.lockshieldSetting !== undefined && d.lockshield
        ? { ...d.lockshield, setting: r.lockshieldSetting }
        : d.lockshield;
      if (d.valveType === r.valveType && d.valvePreset === r.valvePreset && lockshield === d.lockshield
        && d.valveFlowSettingLpm === r.flowSettingLpm) return n;
      return { ...n, data: { ...n.data, valveType: r.valveType, valvePreset: r.valvePreset, valveFlowSettingLpm: r.flowSettingLpm, lockshield } } as typeof n;
    }));
    if (balancing.length > 0) {
      const balById = new Map(balancing.map(b => [b.edgeId, b]));
      setEdges(es => es.map(e => {
        const b = balById.get(e.id);
        const pd = e.data as PipeData | undefined;
        if (!b || !pd?.balancingValve || pd.balancingValve.setting === b.setting) return e;
        return { ...e, data: { ...pd, balancingValve: { ...pd.balancingValve, setting: b.setting } } } as PipeEdgeData;
      }));
    }
  }, [nodes, edges, globalParams, setNodes, setEdges]);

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
        setSimRunInfo({ at: new Date(), inputKey: simulationInputKey(nodes, edges, globalParams) });
        // Auto-select first data point to show initial state correctly
        setSelectedTimeIdx(0);
        // Also show hydraulic result from first step
        if (result.length > 0) {
          const radiatorTemps = new Map(
            nodes.filter(n => n.type === 'radiator')
              .map(n => [n.id, (n.data as RadiatorData).roomStartTemp])
          );
          const initSupplyTemp = resolveSupplyTemp(nodes, globalParams);
          // Mit derselben Vorlauftemperatur wie angezeigt (sonst rechnete der Solver mit 70 °C)
          setHydraulicResult({ ...solveHydraulics(nodes, edges, radiatorTemps, { supplyTemp: initSupplyTemp }), outsideTemp: globalParams.outsideTemp, supplyTempUsed: initSupplyTemp });
        }
      }
      setSimRunning(false);
    }, 0);
  }, [nodes, edges, globalParams]);

  /** Aktueller Stand als Projektdatei-Objekt (JSON-Export, Share-Link, lokaler Speicher). */
  const buildNetworkExport = useCallback(
    (): NetworkExport => ({ version: 1 as const, name: projectName, nodes, edges, globalParams }),
    [projectName, nodes, edges, globalParams],
  );

  const handleGenerateShareLink = useCallback(async () => {
    try {
      const encoded = await encodeStateToUrl(buildNetworkExport());
      const shareLink = getShareLink(encoded);
      // Copy to clipboard and show feedback
      await navigator.clipboard.writeText(shareLink);
      alert('Link in die Zwischenablage kopiert!');
    } catch (err) {
      console.error('Fehler beim Generieren des Share-Links:', err);
      alert('Fehler beim Generieren des Share-Links');
    }
  }, [buildNetworkExport]);

  // ── Lokaler Speicher (Versionen) ────────────────────────────────────────────

  /** Speichern legt immer eine **neue Version** an (neues Projekt, falls keins geladen ist). */
  const handleSaveToStorage = useCallback(() => {
    const name = projectName.trim() || 'Unbenanntes Projekt';
    const result = addVersion(projects, currentProjectId, name, buildNetworkExport());
    const written = writeProjects(result.projects);
    if (!written.ok) { alert(`Speichern fehlgeschlagen: ${written.error}`); return; }
    setProjects(result.projects);
    setCurrentProjectId(result.projectId);
  }, [projects, currentProjectId, projectName, buildNetworkExport]);

  const handleLoadStoredVersion = useCallback((project: StoredProject, version: StoredVersion) => {
    applyNetwork(version.data);
    // applyNetwork verwirft die Projektzuordnung (fremdes Netz) – hier bewusst setzen
    setCurrentProjectId(project.id);
    setShowStorageModal(false);
  }, [applyNetwork]);

  const handleDeleteStoredVersion = useCallback((projectId: string, versionId: string) => {
    const next = deleteStoredVersion(projects, projectId, versionId);
    const written = writeProjects(next);
    if (!written.ok) { alert(`Löschen fehlgeschlagen: ${written.error}`); return; }
    setProjects(next);
    if (!next.some(p => p.id === currentProjectId)) setCurrentProjectId(undefined);
  }, [projects, currentProjectId]);

  const handleDeleteStoredProject = useCallback((projectId: string) => {
    const next = deleteStoredProject(projects, projectId);
    const written = writeProjects(next);
    if (!written.ok) { alert(`Löschen fehlgeschlagen: ${written.error}`); return; }
    setProjects(next);
    if (currentProjectId === projectId) setCurrentProjectId(undefined);
  }, [projects, currentProjectId]);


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
      roomHeatW: r.roomHeatW,
      supplyTemp: r.supplyTemp,
      screedTemp: r.screedTemp,
      surfaceTemp: r.surfaceTemp,
      radiatorReturnTemp: r.radiatorReturnTemp,
      radiatorHeatW: r.radiatorHeatW,
      rtbPos: r.rtbPos,
      circuitId: r.circuitId,
    }));
    const mixers: MixerResult[] | undefined = dp.mixers?.map(m => ({
      nodeId: m.nodeId,
      primarySupplyTemp: m.primarySupplyTemp,
      supplyTemp: m.supplyTemp,
      targetTemp: m.targetTemp,
      returnTemp: m.returnTemp,
      primaryFlowM3h: m.primaryFlowM3h,
      secondaryFlowM3h: m.secondaryFlowM3h,
      primaryFraction: m.secondaryFlowM3h > 1e-9 ? Math.min(1, m.primaryFlowM3h / m.secondaryFlowM3h) : 0,
      valvePos: m.valvePos,
      pumpPressurePa: m.pumpPressurePa,
      heatW: m.heatW,
    }));
    return {
      mixers,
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
              className="bg-slate-600 hover:bg-slate-500 text-white font-semibold px-3 py-1.5 rounded-lg text-sm transition-colors"
              onClick={() => setShowPrint(true)}
              title="Nachweis des hydraulischen Abgleichs drucken oder als PDF speichern (optional mit Hydraulikschema)"
            >
              🖨 Bericht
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
              <button
                className="bg-emerald-600 hover:bg-emerald-500 text-white px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors"
                onClick={handleSaveToStorage}
                title="Aktuellen Stand als neue Version im lokalen Speicher (Browser) ablegen"
              >
                💾 Lokal
              </button>
              <button
                className="bg-blue-600 hover:bg-blue-500 text-white px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors"
                onClick={() => setShowStorageModal(true)}
                title="Gespeicherte Projekte und Versionen verwalten"
              >
                🗄 Projekte{projects.length > 0 ? ` (${projects.length})` : ''}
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

          <div ref={canvasRef} className="flex-1 relative" style={{ touchAction: 'none' }} onDragOver={onDragOver} onDrop={onDrop} onPointerDownCapture={handleSelectOnPointerDown}>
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
              minZoom={MIN_ZOOM}
              maxZoom={MAX_ZOOM}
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
            supplyTemp={resolveSupplyTemp(nodes, globalParams)}
            outsideTemp={globalParams.outsideTemp}
            globalParams={globalParams}
            allNodes={nodes}
          />
        </div>

        {showHydraulicsReport && hydraulicResult && !hydraulicResult.error && (
          <HydraulicsReport
            hydraulicResult={hydraulicResult}
            nodes={nodes}
            edges={edges}
            globalParams={globalParams}
            onClose={() => setShowHydraulicsReport(false)}
          />
        )}
        {showPrint && (
          <PrintReport
            nodes={nodes}
            edges={edges}
            globalParams={globalParams}
            projectName={projectName}
            onUpdateMeta={reportMeta => setGlobalParams(prev => ({ ...prev, reportMeta }))}
            onClose={() => setShowPrint(false)}
            simulation={simResult && simRunInfo ? {
              result: simResult, balance: simBalance, truncated: simTruncated,
              runAt: simRunInfo.at, inputKey: simRunInfo.inputKey,
            } : undefined}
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
        {showStorageModal && (
          <StorageModal
            projects={projects}
            currentProjectId={currentProjectId}
            projectName={projectName}
            onSave={handleSaveToStorage}
            onLoad={handleLoadStoredVersion}
            onDeleteVersion={handleDeleteStoredVersion}
            onDeleteProject={handleDeleteStoredProject}
            onClose={() => setShowStorageModal(false)}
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
