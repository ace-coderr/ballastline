/**
 * Design tokens: the ONLY place colours, type, spacing, radii and motion are defined.
 * A re-skin is a change to this file (and, if needed, components/ui.tsx).
 * applyTokens() writes every token to a CSS custom property on :root; all CSS reads them.
 */
export const tokens = {
  color: {
    bg: "#141414",
    surface: "#1f2022",
    surfaceAlt: "#2a2b2e",
    surfaceRaised: "#26272a",
    border: "rgba(255, 255, 255, 0.09)",
    borderStrong: "rgba(255, 255, 255, 0.2)",
    text: "#f4f5f7",
    textMuted: "#9b9da6",
    textInverse: "#0b0c0e",
    primary: "#6cc7ff",
    primaryHover: "#8ad3ff",
    primarySoft: "rgba(108, 199, 255, 0.14)",
    mint: "#6df0c2",
    coral: "#e8735a",
    coralSoft: "rgba(232, 115, 90, 0.16)",
    accent: "#e8735a",
    success: "#5fe0a4",
    successSoft: "rgba(95, 224, 164, 0.12)",
    warning: "#f0b45c",
    warningSoft: "rgba(240, 180, 92, 0.12)",
    danger: "#ff7b72",
    dangerSoft: "rgba(255, 123, 114, 0.13)",
    info: "#7db7ff",
    infoSoft: "rgba(125, 183, 255, 0.12)",
    banner: "#0d0d0e",
    bannerText: "#c9ccd3",
    focus: "#8ad3ff",
  },
  gradient: {
    brand: "linear-gradient(100deg, #6cc7ff 0%, #6df0c2 100%)",
    brandSoft: "linear-gradient(100deg, rgba(108,199,255,0.18), rgba(109,240,194,0.18))",
  },
  font: {
    body: '"Inter Tight Variable", "Hanken Grotesk", system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif',
    mono: 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
    size: {
      xs: "0.75rem",
      sm: "0.875rem",
      md: "1rem",
      lg: "1.125rem",
      xl: "1.5rem",
      "2xl": "2.1rem",
      "3xl": "clamp(2.4rem, 6vw, 4.2rem)",
    },
    weight: { regular: "400", medium: "500", bold: "650" },
    lineHeight: { tight: "1.08", normal: "1.55" },
    tracking: { tight: "-0.015em", snug: "-0.008em" },
  },
  space: {
    0: "0",
    1: "4px",
    2: "8px",
    3: "12px",
    4: "16px",
    5: "24px",
    6: "32px",
    7: "56px",
    8: "88px",
  },
  radius: { sm: "10px", md: "16px", lg: "22px", xl: "30px", pill: "999px" },
  shadow: {
    sm: "inset 0 1px 0 rgba(255, 255, 255, 0.04)",
    md: "0 18px 40px rgba(0, 0, 0, 0.35), inset 0 1px 0 rgba(255, 255, 255, 0.05)",
    glow: "0 0 0 1px rgba(108, 199, 255, 0.25), 0 10px 40px rgba(108, 199, 255, 0.18)",
  },
  motion: {
    fast: "140ms",
    base: "240ms",
    slow: "560ms",
    ease: "cubic-bezier(0.2, 0.7, 0.2, 1)",
  },
  layout: { maxWidth: "1180px", navHeight: "68px", bannerHeight: "32px" },
} as const;

type Leaf = string | number;
type Tree = { readonly [k: string]: Leaf | Tree };

function flatten(prefix: string, tree: Tree, out: Record<string, string>): void {
  for (const [k, v] of Object.entries(tree)) {
    const name = `${prefix}-${k}`;
    if (typeof v === "object") flatten(name, v, out);
    else out[name] = String(v);
  }
}

/** All tokens as `--group-name: value` pairs. */
export function tokenVariables(): Record<string, string> {
  const out: Record<string, string> = {};
  // The leading "-" plus the "-" joiner yields names like `--color-bg`, `--space-4`.
  flatten("-", tokens as unknown as Tree, out);
  return out;
}

export function applyTokens(root: HTMLElement = document.documentElement): void {
  for (const [name, value] of Object.entries(tokenVariables())) {
    root.style.setProperty(name, value);
  }
}
