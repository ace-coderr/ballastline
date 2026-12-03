import type { PayoffRow } from "@ballastline/engine";
import { fmtUsd } from "../lib/format";

/**
 * Net result at expiry for each price, with and without the hedge.
 * Plain SVG so it reskins through tokens and prints well.
 */
export function PayoffChart({ rows, spot }: { rows: PayoffRow[]; spot: number }) {
  if (rows.length < 2) return null;
  const W = 640;
  const H = 260;
  const pad = { l: 56, r: 12, t: 12, b: 34 };
  const xs = rows.map((r) => r.price);
  const unhedged = rows.map((r) => -r.exposureLossUsd);
  const hedged = rows.map((r) => r.netUsd);
  const ys = [...unhedged, ...hedged, 0];
  const xMin = Math.min(...xs);
  const xMax = Math.max(...xs);
  const yMin = Math.min(...ys);
  const yMax = Math.max(...ys);
  const ySpan = yMax - yMin || 1;
  const X = (x: number) => pad.l + ((x - xMin) / (xMax - xMin || 1)) * (W - pad.l - pad.r);
  const Y = (y: number) => pad.t + (1 - (y - yMin) / ySpan) * (H - pad.t - pad.b);
  const line = (vals: number[]) =>
    rows
      .map((r, i) => `${i === 0 ? "M" : "L"}${X(r.price).toFixed(1)},${Y(vals[i]!).toFixed(1)}`)
      .join(" ");
  const zeroY = Y(0);

  return (
    <figure style={{ margin: 0 }}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="payoff-chart"
        role="img"
        aria-label="Result at expiry with and without the hedge"
      >
        <line
          x1={pad.l}
          x2={W - pad.r}
          y1={zeroY}
          y2={zeroY}
          stroke="var(--color-borderStrong)"
          strokeDasharray="4 4"
        />
        {spot >= xMin && spot <= xMax && (
          <g>
            <line
              x1={X(spot)}
              x2={X(spot)}
              y1={pad.t}
              y2={H - pad.b}
              stroke="var(--color-borderStrong)"
            />
            <text x={X(spot) + 4} y={pad.t + 12} fontSize="11" fill="var(--color-textMuted)">
              today
            </text>
          </g>
        )}
        <path
          d={line(unhedged)}
          className="draw"
          pathLength={1}
          fill="none"
          stroke="var(--color-danger)"
          strokeWidth="2.5"
          strokeLinecap="round"
        />
        <path
          d={line(hedged)}
          className="draw"
          pathLength={1}
          fill="none"
          stroke="var(--color-primary)"
          strokeWidth="2.5"
          strokeLinecap="round"
        />
        {[yMin, 0, yMax].map((v, i) => (
          <text
            key={i}
            x={pad.l - 6}
            y={Y(v) + 4}
            fontSize="11"
            textAnchor="end"
            fill="var(--color-textMuted)"
          >
            {fmtUsd(v, 0)}
          </text>
        ))}
        {[xMin, (xMin + xMax) / 2, xMax].map((v, i) => (
          <text
            key={i}
            x={X(v)}
            y={H - 10}
            fontSize="11"
            textAnchor={i === 0 ? "start" : i === 2 ? "end" : "middle"}
            fill="var(--color-textMuted)"
          >
            {fmtUsd(v, v < 100 ? 2 : 0)}
          </text>
        ))}
      </svg>
      <figcaption className="row small muted">
        <span>
          <span style={{ color: "var(--color-danger)" }}>━</span> without the hedge
        </span>
        <span>
          <span style={{ color: "var(--color-primary)" }}>━</span> with the hedge (after the
          premium)
        </span>
        <span>Horizontal axis: price at expiry. Vertical: your result versus today.</span>
      </figcaption>
    </figure>
  );
}
