/**
 * Diagramme für den Simulationsanhang des Druckberichts – reines SVG mit fester
 * Breite, damit sie im PDF scharf und ohne Layout-Messung gedruckt werden.
 *
 * Farben (auf Farbfehlsichtigkeit geprüft): Vorlauf rot, Rücklauf blau,
 * Mischer-Vorlauf grün (zweiter Mischer gelb); Leistung orange als einzige
 * Reihe ihres Diagramms. Raumabweichung: blau = zu kalt, rot = zu warm,
 * grau = im Toleranzband. Texte stehen immer in Schriftfarbe, nie in der
 * Reihenfarbe.
 */
import type { ReactNode } from 'react';
import { niceTicks, type SimRoomSummary } from '../engine/simulationSummary';
import { SERIES_COLORS } from './printChartColors';

const INK = '#191919';
const INK2 = '#666666';
const GRID = '#e7e7e7';
const AXIS = '#c2c2c2';
const WINDOW_FILL = '#f4f4f4';
const BAND_FILL = '#eeeeee';


/** Breite in viewBox-Einheiten ≈ CSS-Pixel der A4-Druckseite (186 mm Satzspiegel). */
const W = 700;
const FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif';

const num = (v: number, d: number) => v.toFixed(d).replace('.', ',').replace('-', '−');

/** Nachkommastellen, mit denen alle Vielfachen von `step` exakt erscheinen (2,5 → 1). */
function decimals(step: number) {
  for (let d = 0; d < 4; d++) if (Math.abs(step * 10 ** d - Math.round(step * 10 ** d)) < 1e-9) return d;
  return 4;
}

/** Teilung der Zeitachse in ganzen Stunden (1, 2, 3, 4, 6, 12, 24 h …). */
function hourTicks(maxH: number) {
  if (maxH < 2) return niceTicks(0, maxH, 7);
  const step = [1, 2, 3, 4, 6, 12, 24, 48, 72, 168].find(s => maxH / s <= 8) ?? 168;
  const hi = Math.ceil(maxH / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let t = 0; t <= hi + 1e-9; t += step) ticks.push(t);
  return { lo: 0, hi, step, ticks };
}

export function LegendKey({ color, children, dot }: { color: string; children: ReactNode; dot?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1">
      <svg width="16" height="8" aria-hidden="true">
        {dot
          ? <circle cx="8" cy="4" r="3.5" fill={color} />
          : <line x1="1" y1="4" x2="15" y2="4" stroke={color} strokeWidth="2" strokeLinecap="round" />}
      </svg>
      {children}
    </span>
  );
}

export interface TimeSeries {
  name: string;
  color: string;
  /** Ein Wert je Zeitschritt; null = Lücke. */
  values: (number | null)[];
}

/**
 * Liniendiagramm über der Zeit mit einer y-Achse. Der Auswertezeitraum
 * (zweite Hälfte) ist grau hinterlegt.
 */
export function TimeChart({ hours, series, windowStartH, height = 130, zeroBased = false, digits = 1 }: {
  hours: number[];
  series: TimeSeries[];
  windowStartH: number;
  height?: number;
  /** y-Achse bei 0 beginnen (Leistung). */
  zeroBased?: boolean;
  /** Nachkommastellen der Endwerte. */
  digits?: number;
}) {
  const m = { l: 34, r: 40, t: 12, b: 26 };
  const pw = W - m.l - m.r, ph = height - m.t - m.b;
  const maxH = hours[hours.length - 1] ?? 1;
  const xt = hourTicks(maxH);
  let lo = Infinity, hi = -Infinity;
  for (const s of series) for (const v of s.values) if (v != null && Number.isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  if (zeroBased) lo = Math.min(0, lo);
  const yt = niceTicks(lo, hi, 5);
  const x = (h: number) => m.l + (h / xt.hi) * pw;
  const y = (v: number) => m.t + ph - ((v - yt.lo) / (yt.hi - yt.lo)) * ph;

  const pathOf = (vals: (number | null)[]) => {
    let d = '', pen = false;
    vals.forEach((v, i) => {
      if (v == null || !Number.isFinite(v)) { pen = false; return; }
      d += `${pen ? 'L' : 'M'}${x(hours[i]).toFixed(1)} ${y(v).toFixed(1)}`;
      pen = true;
    });
    return d;
  };

  // Endwerte nur, wenn sie sich nicht überlappen (sonst trägt die Legende)
  const ends = series.map(s => {
    for (let i = s.values.length - 1; i >= 0; i--) { const v = s.values[i]; if (v != null && Number.isFinite(v)) return v; }
    return null;
  });
  const endYs = ends.filter((v): v is number => v != null).map(y).sort((a, b) => a - b);
  const endsFit = endYs.every((v, i) => i === 0 || v - endYs[i - 1] >= 11);

  return (
    <svg viewBox={`0 0 ${W} ${height}`} width="100%" style={{ fontFamily: FONT, display: 'block' }} role="img"
      aria-label={`${series.map(s => s.name).join(', ')} über der Zeit`}>
      <rect x={x(windowStartH)} y={m.t} width={x(maxH) - x(windowStartH)} height={ph} fill={WINDOW_FILL} />
      <text x={x(maxH) - 3} y={m.t + 9} fontSize="8" fill={INK2} textAnchor="end">Auswertezeitraum</text>
      {yt.ticks.map(t => (
        <g key={`y${t}`}>
          <line x1={m.l} x2={m.l + pw} y1={y(t)} y2={y(t)} stroke={GRID} strokeWidth="1" />
          <text x={m.l - 4} y={y(t) + 3} fontSize="9" fill={INK2} textAnchor="end" style={{ fontVariantNumeric: 'tabular-nums' }}>
            {num(t, decimals(yt.step))}
          </text>
        </g>
      ))}
      <line x1={m.l} x2={m.l + pw} y1={m.t + ph} y2={m.t + ph} stroke={AXIS} strokeWidth="1" />
      {xt.ticks.map(t => (
        <text key={`x${t}`} x={x(t)} y={m.t + ph + 11} fontSize="9" fill={INK2} textAnchor="middle" style={{ fontVariantNumeric: 'tabular-nums' }}>
          {num(t, decimals(xt.step))}
        </text>
      ))}
      <text x={m.l + pw} y={height - 2} fontSize="8" fill={INK2} textAnchor="end">Zeit in h</text>
      {series.map(s => (
        <path key={s.name} d={pathOf(s.values)} fill="none" stroke={s.color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
      ))}
      {endsFit && series.map((s, i) => ends[i] != null && (
        <text key={`e${s.name}`} x={m.l + pw + 4} y={y(ends[i]!) + 3} fontSize="9" fill={INK} style={{ fontVariantNumeric: 'tabular-nums' }}>
          {num(ends[i]!, digits)}
        </text>
      ))}
    </svg>
  );
}

/**
 * Abweichung der Raumtemperatur vom Sollwert: Punkt = Mittelwert, Balken =
 * Spannweite im Auswertezeitraum, graues Band = ±0,5 K Toleranz.
 */
export function RoomDeviationChart({ rooms }: { rooms: SimRoomSummary[] }) {
  const rows = rooms.filter(r => Number.isFinite(r.temp.avg));
  const rowH = 15;
  const m = { l: 186, r: 46, t: 6, b: 26 };
  const pw = W - m.l - m.r, ph = rows.length * rowH;
  const height = m.t + ph + m.b;
  const dev = rows.flatMap(r => [r.temp.min - r.targetTemp, r.temp.max - r.targetTemp]);
  const xt = niceTicks(Math.min(-1, ...dev), Math.max(1, ...dev), 9);
  const x = (v: number) => m.l + ((v - xt.lo) / (xt.hi - xt.lo)) * pw;
  const colorOf = (d: number) => (d > 0.5 ? SERIES_COLORS.warm : d < -0.5 ? SERIES_COLORS.cold : SERIES_COLORS.ok);
  const shortName = (s: string) => (s.length > 33 ? `${s.slice(0, 32).trimEnd()}…` : s);

  return (
    <svg viewBox={`0 0 ${W} ${height}`} width="100%" style={{ fontFamily: FONT, display: 'block' }} role="img"
      aria-label="Abweichung der Raumtemperaturen vom Sollwert">
      <rect x={x(-0.5)} y={m.t} width={x(0.5) - x(-0.5)} height={ph} fill={BAND_FILL} />
      {xt.ticks.map(t => (
        <g key={t}>
          <line x1={x(t)} x2={x(t)} y1={m.t} y2={m.t + ph} stroke={t === 0 ? AXIS : GRID} strokeWidth="1" />
          <text x={x(t)} y={m.t + ph + 11} fontSize="9" fill={INK2} textAnchor="middle" style={{ fontVariantNumeric: 'tabular-nums' }}>
            {t > 0 ? '+' : ''}{num(t, decimals(xt.step))}
          </text>
        </g>
      ))}
      <text x={m.l + pw} y={height - 2} fontSize="8" fill={INK2} textAnchor="end">Abweichung vom Sollwert in K</text>
      {rows.map((r, i) => {
        const cy = m.t + i * rowH + rowH / 2;
        const avg = r.temp.avg - r.targetTemp;
        const c = colorOf(avg);
        return (
          <g key={r.key}>
            <text x={m.l - 6} y={cy + 3} fontSize="9" fill={INK} textAnchor="end">{shortName(r.name)}</text>
            <line x1={x(r.temp.min - r.targetTemp)} x2={x(r.temp.max - r.targetTemp)} y1={cy} y2={cy}
              stroke={c} strokeOpacity="0.35" strokeWidth="5" strokeLinecap="round" />
            <circle cx={x(avg)} cy={cy} r="4" fill={c} stroke="#ffffff" strokeWidth="2" />
            <text x={W - 4} y={cy + 3} fontSize="9" fill={INK} textAnchor="end" style={{ fontVariantNumeric: 'tabular-nums' }}>
              {avg >= 0.05 ? '+' : ''}{num(avg, 1)} K
            </text>
          </g>
        );
      })}
    </svg>
  );
}
