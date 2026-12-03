import type { Candle } from "@ballastline/engine";
import { fmtUsd } from "../lib/format";

/**
 * Real Phoenix daily mark prices as a line with the high-low range behind it. Plain SVG, so it
 * follows the tokens; the line draws itself in on load.
 */
export function CandleChart({ candles, label }: { candles: Candle[]; label: string }) {
  if (candles.length < 2) return null;
  const W = 720;
  const H = 280;
  const pad = { l: 56, r: 12, t: 12, b: 28 };
  const lo = Math.min(...candles.map((c) => c.markLow));
  const hi = Math.max(...candles.map((c) => c.markHigh));
  const span = hi - lo || 1;
  const X = (i: number) => pad.l + (i / (candles.length - 1)) * (W - pad.l - pad.r);
  const Y = (v: number) => pad.t + (1 - (v - lo) / span) * (H - pad.t - pad.b);
  const line = candles
    .map((c, i) => `${i === 0 ? "M" : "L"}${X(i).toFixed(1)},${Y(c.markClose).toFixed(1)}`)
    .join(" ");
  const area = `${line} L${X(candles.length - 1).toFixed(1)},${H - pad.b} L${pad.l},${H - pad.b} Z`;
  const day = (t: number) =>
    new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const ticks = [lo, (lo + hi) / 2, hi];
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="candles-chart"
      role="img"
      aria-label={`${label} daily mark price, last ${candles.length} days`}
    >
      <defs>
        <linearGradient id="cc-line" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#6cc7ff" />
          <stop offset="1" stopColor="#6df0c2" />
        </linearGradient>
        <linearGradient id="cc-fill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#6cc7ff" stopOpacity="0.22" />
          <stop offset="1" stopColor="#6cc7ff" stopOpacity="0" />
        </linearGradient>
      </defs>
      {ticks.map((v, i) => (
        <g key={i}>
          <line
            x1={pad.l}
            x2={W - pad.r}
            y1={Y(v)}
            y2={Y(v)}
            stroke="var(--color-border)"
            strokeDasharray="3 5"
          />
          <text
            x={pad.l - 8}
            y={Y(v) + 4}
            fontSize="11"
            textAnchor="end"
            fill="var(--color-textMuted)"
          >
            {fmtUsd(v, v < 100 ? 2 : 0)}
          </text>
        </g>
      ))}
      <path d={area} fill="url(#cc-fill)" />
      <path
        d={line}
        className="draw"
        pathLength={1}
        fill="none"
        stroke="url(#cc-line)"
        strokeWidth="2.5"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      <text x={pad.l} y={H - 8} fontSize="11" fill="var(--color-textMuted)">
        {day(candles[0]!.time)}
      </text>
      <text x={W - pad.r} y={H - 8} fontSize="11" textAnchor="end" fill="var(--color-textMuted)">
        {day(candles.at(-1)!.time)}
      </text>
    </svg>
  );
}
