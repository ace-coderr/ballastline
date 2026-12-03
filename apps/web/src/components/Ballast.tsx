/**
 * The signature object: a glossy dark ballast weight drawn with SVG gradients (no 3D library),
 * floating slowly, with pills of LIVE values orbiting it. Motion respects prefers-reduced-motion
 * through the global rule in global.css.
 */
import type { ReactNode } from "react";

export interface PillSpec {
  key: string;
  label: string;
  value: ReactNode;
  /** Shown on hover: where the number came from and when. */
  title: string;
}

const POSITIONS = [
  { top: "6%", left: "0%", delay: "0s" },
  { top: "26%", right: "-2%", delay: "-2s" },
  { bottom: "26%", left: "-4%", delay: "-4s" },
  { bottom: "6%", right: "6%", delay: "-1s" },
] as const;

export function Ballast({ pills }: { pills: PillSpec[] }) {
  return (
    <div className="stage" aria-label="A ballast weight with live market values">
      <svg className="ballast" viewBox="0 0 240 280" role="img" aria-label="Ballast weight">
        <defs>
          <linearGradient id="bw-body" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#3a3c40" />
            <stop offset="0.45" stopColor="#1b1c1e" />
            <stop offset="1" stopColor="#0c0d0e" />
          </linearGradient>
          <linearGradient id="bw-rim" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" stopColor="#6cc7ff" stopOpacity="0.9" />
            <stop offset="0.5" stopColor="#6cc7ff" stopOpacity="0" />
            <stop offset="1" stopColor="#6df0c2" stopOpacity="0.6" />
          </linearGradient>
          <radialGradient id="bw-spec" cx="0.3" cy="0.22" r="0.6">
            <stop offset="0" stopColor="#ffffff" stopOpacity="0.55" />
            <stop offset="1" stopColor="#ffffff" stopOpacity="0" />
          </radialGradient>
          <linearGradient id="bw-ring" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#8a8d94" />
            <stop offset="1" stopColor="#2b2c2f" />
          </linearGradient>
        </defs>
        {/* shackle */}
        <path
          d="M92 62c0-34 14-50 28-50s28 16 28 50"
          fill="none"
          stroke="url(#bw-ring)"
          strokeWidth="13"
          strokeLinecap="round"
        />
        {/* body: a tapered weight */}
        <path d="M78 64h84l54 190c2 8-3 14-11 14H35c-8 0-13-6-11-14z" fill="url(#bw-body)" />
        <path d="M78 64h84l54 190c2 8-3 14-11 14H35c-8 0-13-6-11-14z" fill="url(#bw-spec)" />
        <path
          d="M78 64h84l54 190c2 8-3 14-11 14H35c-8 0-13-6-11-14z"
          fill="none"
          stroke="url(#bw-rim)"
          strokeWidth="1.5"
        />
        {/* collar */}
        <rect x="70" y="58" width="100" height="18" rx="9" fill="url(#bw-ring)" />
        {/* embossed marking */}
        <text
          x="120"
          y="190"
          textAnchor="middle"
          fontSize="30"
          fontWeight="700"
          letterSpacing="2"
          fill="#ffffff"
          fillOpacity="0.07"
          fontFamily="Inter Tight Variable, system-ui, sans-serif"
        >
          MAX LOSS
        </text>
      </svg>
      {pills.slice(0, POSITIONS.length).map((p, i) => (
        <span
          key={p.key}
          className="live-pill"
          title={p.title}
          style={{ ...POSITIONS[i]!, animationDelay: POSITIONS[i]!.delay }}
        >
          <span className="k">{p.label}</span>
          <b>{p.value}</b>
        </span>
      ))}
    </div>
  );
}
