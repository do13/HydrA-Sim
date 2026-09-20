import { Handle, Position, useUpdateNodeInternals } from '@xyflow/react';
import { useEffect } from 'react';
import type { NodeProps } from '@xyflow/react';
import type { BufferSourceNodeT, BufferSourceData, BufferNodeT, BufferData } from '../../types';
import { useHydraulics } from '../../context/HydraulicsContext';
import { useTimeline } from '../../context/SimTimelineContext';
import { useTopology } from '../../context/TopologyContext';
import { formatPressure } from '../../utils/units';

// ── New buffer node (topology-aware) ─────────────────────────────────────────

const VL_COLOUR = '#ea580c'; // Vorlauf
const RL_COLOUR = '#3b82f6'; // Rücklauf

/** Kleines Anschluss-Etikett, auf Höhe des jeweiligen Handles. */
function PortBadge({ side, top, text, colour, hint, hintBelow }: {
  side: 'left' | 'right';
  top: string;
  text: string;
  colour: string;
  /** Zusatzhinweis, z. B. dass hier der implizite Heizkreisrücklauf eintritt. */
  hint?: string;
  hintBelow?: boolean;
}) {
  const offset = hintBelow ? 12 : -12;
  return (
    <>
      <span
        className="absolute text-[9px] font-semibold leading-none px-1 py-0.5 rounded bg-white/85 pointer-events-none whitespace-nowrap"
        style={{ [side]: 4, top, transform: 'translateY(-50%)', color: colour }}
      >
        {text}
      </span>
      {hint && (
        <span
          className="absolute text-[8px] leading-none text-blue-500 pointer-events-none whitespace-nowrap"
          style={{ [side]: 4, top, transform: `translateY(calc(-50% + ${offset}px))` }}
        >
          {hint}
        </span>
      )}
    </>
  );
}

/** Gestrichelter Stummel: markiert einen Anschluss, der implizit gespeist wird. */
function ImplicitStub({ side, top }: { side: 'left' | 'right'; top: string }) {
  return (
    <span
      className="absolute pointer-events-none"
      style={{
        [side]: -18, top, width: 18, height: 0,
        borderTop: `2px dashed ${RL_COLOUR}`,
      }}
    />
  );
}

export function BufferNode({ data, selected, id }: NodeProps<BufferNodeT>) {
  const d = data as BufferData;
  const timeline = useTimeline();
  const topology = useTopology();
  const updateNodeInternals = useUpdateNodeInternals();
  const bufSnap = timeline.point?.buffer;
  const isParallel = d.topology === 'parallel';

  // Der Puffer hat je nach Topologie einen **anderen Satz von Anschlüssen**.
  // React Flow merkt sich die Anschlüsse bei der Messung des Knotens; ohne
  // Neumessung findet der Verbindungsstart die neue Handle-ID (z. B. `out`)
  // nicht in den internen handleBounds und bricht still ab – es erscheint
  // keine Verbindungslinie, obwohl der Cursor zum Fadenkreuz wird.
  useEffect(() => {
    updateNodeInternals(id);
  }, [id, updateNodeInternals, d.topology]);

  // Wird dieser Rücklauf-Anschluss implizit (vom Heizkreis) gespeist?
  const implicitPort = topology?.implicitReturnPorts.find(p => p.nodeId === id)?.portId;

  // Build layer colour gradient from actual temperatures (if simulation running)
  const layerTemps = bufSnap?.layerTemps;
  const nLayers = d.bufferLayers ?? 10;

  const primaryFlowM3h = bufSnap?.primaryFlowM3h;
  const circuitFlowM3h = timeline.point?.totalFlowM3h;

  return (
    <div
      className={`relative rounded-xl border-2 shadow-sm transition-shadow ${
        selected ? 'border-cyan-600 shadow-md shadow-cyan-100' : 'border-cyan-400'
      }`}
      style={{ width: 212, height: 152, background: 'linear-gradient(to bottom, #fff7ed, #eff6ff)' }}
    >
      <div className="absolute top-0 left-0 right-0 bg-cyan-600 text-white text-xs font-bold px-2 py-1 rounded-t-xl text-center tracking-wide truncate">
        {d.label}
      </div>

      {/* Mittlerer Bereich: Schichtbild + Kenndaten */}
      <div className="absolute left-0 right-0 flex flex-col items-center justify-center gap-0.5"
        style={{ top: 52, bottom: 44 }}>
        <div className="flex gap-0.5 justify-center mb-1">
          {Array.from({ length: nLayers }, (_, i) => {
            let r = 100, g = 150, b = 220;
            if (layerTemps && layerTemps.length > 0) {
              const tMin = Math.min(...layerTemps);
              const tMax = Math.max(...layerTemps);
              const frac = tMax > tMin ? (layerTemps[i] - tMin) / (tMax - tMin) : 0.5;
              r = Math.round(frac * 220 + (1 - frac) * 100);
              g = Math.round(frac * 100 + (1 - frac) * 150);
              b = Math.round((1 - frac) * 220 + frac * 80);
            } else {
              const frac = i / Math.max(1, nLayers - 1);
              r = Math.round(frac * 220 + (1 - frac) * 100);
              g = Math.round(frac * 100 + (1 - frac) * 150);
              b = Math.round((1 - frac) * 220 + frac * 80);
            }
            return (
              <div key={i} className="rounded-sm"
                style={{ width: 7, height: 26, background: `rgb(${r},${g},${b})` }} />
            );
          })}
        </div>
        <div className="text-xs text-center text-cyan-800 font-medium">{d.bufferVolume} L</div>
        <div className="text-xs text-center text-gray-500">
          {isParallel ? '4-Anschluss · parallel' : '2-Anschluss · im Rücklauf'}
        </div>
        {bufSnap && (
          <div className="text-xs text-center text-gray-400">
            oben {bufSnap.topTemp.toFixed(1)} / unten {bufSnap.bottomTemp.toFixed(1)} °C
          </div>
        )}
      </div>

      {/* Anschluss-Beschriftung auf Handle-Höhe (25 % / 75 %) */}
      {isParallel ? (
        <>
          <PortBadge side="left"  top="25%" text="VL ein" colour={VL_COLOUR} />
          <PortBadge side="left"  top="75%" text="RL aus" colour={RL_COLOUR} />
          <PortBadge side="right" top="25%" text="VL aus" colour={VL_COLOUR} />
          <PortBadge side="right" top="75%" text="RL ein" colour={RL_COLOUR}
            hint={implicitPort === 'sec-bot' ? 'Heizkreisrücklauf (implizit)' : undefined} />
          {implicitPort === 'sec-bot' && <ImplicitStub side="right" top="75%" />}
        </>
      ) : (
        <>
          <PortBadge side="left"  top="25%" text="RL ein" colour={RL_COLOUR}
            hint={implicitPort === 'in' ? 'Heizkreisrücklauf (implizit)' : undefined} />
          <PortBadge side="right" top="75%" text="RL aus" colour={RL_COLOUR} />
          {implicitPort === 'in' && <ImplicitStub side="left" top="25%" />}
        </>
      )}

      {/* Volumenströme beider Kreise */}
      <div className="absolute left-0 right-0 bottom-0.5 text-center text-[10px] leading-tight text-gray-600">
        {isParallel ? (
          <span>
            <span className="font-semibold" style={{ color: '#c2410c' }}>primär</span>{' '}
            {primaryFlowM3h != null ? `${primaryFlowM3h.toFixed(2)} m³/h` : '–'}
            <span className="text-gray-300"> · </span>
            <span className="font-semibold" style={{ color: '#1d4ed8' }}>sekundär</span>{' '}
            {circuitFlowM3h != null ? `${circuitFlowM3h.toFixed(2)} m³/h` : '–'}
          </span>
        ) : (
          <span>
            <span className="font-semibold" style={{ color: '#1d4ed8' }}>Rücklauf</span>{' '}
            {circuitFlowM3h != null ? `${circuitFlowM3h.toFixed(2)} m³/h` : '–'}
          </span>
        )}
      </div>

      {isParallel ? (
        // ── 4-port parallel – ALL handles type="source" for draggability ─────
        <>
          <Handle id="prim-top" type="source" position={Position.Left}
            style={{ top: '25%', background: VL_COLOUR, width: 13, height: 13 }}
            title="Primärvorlauf EIN (heiß vom Erzeuger) – verbinden mit Generator hot-out" />
          <Handle id="prim-bot" type="source" position={Position.Left}
            style={{ top: '75%', background: RL_COLOUR, width: 13, height: 13 }}
            title="Primärrücklauf AUS (kalt zum Erzeuger) – verbinden mit Generator cold-in" />
          <Handle id="sec-top" type="source" position={Position.Right}
            style={{ top: '25%', background: VL_COLOUR, width: 13, height: 13 }}
            title="Sekundärvorlauf AUS (heiß in den Heizkreis) – verbinden mit Pumpe/Junction" />
          <Handle id="sec-bot" type="source" position={Position.Right}
            style={{ top: '75%', background: RL_COLOUR, width: 13, height: 13 }}
            title="Sekundärrücklauf EIN – hier tritt der Heizkreisrücklauf ein (implizit, muss nicht verdrahtet werden)" />
        </>
      ) : (
        // ── 2-port series-return ─────────────────────────────────────────────
        // Einbau im Rücklauf: Heizkreisrücklauf tritt bei `in` ein (implizit),
        // Austritt `out` geht zum Erzeuger-Eingang (cold-in).
        <>
          <Handle id="in" type="source" position={Position.Left}
            style={{ top: '25%', background: RL_COLOUR, width: 13, height: 13 }}
            title="Eingang Heizkreisrücklauf (implizit – muss nicht verdrahtet werden): fließt unten ein und oben wieder heraus" />
          <Handle id="out" type="source" position={Position.Right}
            style={{ top: '75%', background: RL_COLOUR, width: 13, height: 13 }}
            title="Ausgang – zum Erzeuger-Eingang (cold-in), durch den Speicher vorgewärmt" />
        </>
      )}
    </div>
  );
}

// ── Legacy buffer-source node (kept for backward compatibility) ───────────────

export function BufferSourceNode({ data, selected, id }: NodeProps<BufferSourceNodeT>) {
  const d = data as BufferSourceData;
  const hydraulics = useHydraulics();
  const timeline = useTimeline();
  const bufSnap = timeline.point?.buffer;

  const supplyPressure = hydraulics?.nodePressures.get(id);

  return (
    <div
      className={`rounded-xl border-2 shadow-sm transition-shadow ${
        selected ? 'border-cyan-600 shadow-md shadow-cyan-100' : 'border-cyan-400'
      }`}
      style={{ width: 160, background: 'linear-gradient(to bottom, #fff7ed, #eff6ff)' }}
    >
      <div className="bg-cyan-600 text-white text-xs font-bold px-2 py-1 rounded-t-xl text-center tracking-wide truncate">
        {d.label}
      </div>

      <div className="px-3 py-1.5">
        <div className="flex gap-0.5 justify-center mb-1">
          {[...Array(d.bufferLayers ?? 10)].map((_, i) => {
            const layerTemps = bufSnap?.layerTemps;
            let r = 100, g = 150, b = 220;
            if (layerTemps && layerTemps.length > i) {
              const tMin = Math.min(...layerTemps);
              const tMax = Math.max(...layerTemps);
              const frac = tMax > tMin ? (layerTemps[i] - tMin) / (tMax - tMin) : i / Math.max(1, (d.bufferLayers ?? 10) - 1);
              r = Math.round(frac * 220 + (1 - frac) * 100);
              g = Math.round(frac * 100 + (1 - frac) * 150);
              b = Math.round((1 - frac) * 220 + frac * 80);
            } else {
              const frac = i / ((d.bufferLayers ?? 10) - 1);
              r = Math.round(frac * 220 + (1 - frac) * 100);
              g = Math.round(frac * 100 + (1 - frac) * 150);
              b = Math.round((1 - frac) * 220 + frac * 80);
            }
            return (
              <div key={i} className="rounded-sm"
                style={{ width: 8, height: 28, background: `rgb(${r},${g},${b})` }} />
            );
          })}
        </div>
        <div className="text-xs text-center text-cyan-800 font-medium">{d.bufferVolume} L</div>
        <div className="text-xs text-center text-orange-600">
          {d.generatorPower / 1000} kW
          <span className="text-gray-400 ml-1">
            ({d.generatorMode === 'on-off' ? `${d.generatorOnTemp}/${d.generatorOffTemp}°C` : 'konst.'})
          </span>
        </div>
        {supplyPressure !== undefined && (
          <div className="text-xs text-center text-gray-400 mt-0.5">
            {formatPressure(supplyPressure)}
          </div>
        )}
      </div>

      <Handle
        id="out"
        type="source"
        position={Position.Right}
        style={{ background: '#3b82f6', width: 10, height: 10 }}
      />
    </div>
  );
}

