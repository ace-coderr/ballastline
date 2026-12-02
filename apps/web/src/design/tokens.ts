/**
 * Design tokens: the ONLY place colours, type, spacing, radii and motion are defined.
 * A re-skin is a change to this file (and, if needed, components/ui.tsx).
 * applyTokens() writes every token to a CSS custom property on :root; all CSS reads them.
 */
export const tokens = {
  color: {
    bg: "#f5f7fa",
    surface: "#ffffff",
    surfaceAlt: "#eef2f6",
    border: "#d9e0e8",
    borderStrong: "#b7c3d1",
    text: "#0d1b2a",
    textMuted: "#5b6b7d",
    textInverse: "#ffffff",
    primary: "#0b6e78",
    primaryHover: "#095a63",
    primarySoft: "#dff1f2",
    accent: "#d9822b",
    success: "#1b7f4b",
    successSoft: "#e1f4ea",
    warning: "#a35f00",
    warningSoft: "#fff2d9",
    danger: "#b3261e",
    dangerSoft: "#fbe4e2",
    info: "#2456a6",
    infoSoft: "#e3ecfa",
    banner: "#0d1b2a",
    bannerText: "#e9f1f7",
    focus: "#2a7de1",
  },
  font: {
    body: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
    mono: 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
    size: {
      xs: "0.75rem",
      sm: "0.875rem",
      md: "1rem",
      lg: "1.125rem",
      xl: "1.375rem",
      "2xl": "1.75rem",
      "3xl": "2.5rem",
    },
    weight: { regular: "400", medium: "500", bold: "700" },
    lineHeight: { tight: "1.2", normal: "1.5" },
  },
  space: {
    0: "0",
    1: "4px",
    2: "8px",
    3: "12px",
    4: "16px",
    5: "24px",
    6: "32px",
    7: "48px",
    8: "72px",
  },
  radius: { sm: "6px", md: "10px", lg: "16px", pill: "999px" },
  shadow: {
    sm: "0 1px 2px rgba(13, 27, 42, 0.06)",
    md: "0 4px 14px rgba(13, 27, 42, 0.08)",
  },
  motion: {
    fast: "120ms",
    base: "220ms",
    slow: "420ms",
    ease: "cubic-bezier(0.2, 0.7, 0.2, 1)",
  },
  layout: { maxWidth: "1120px", navHeight: "60px", bannerHeight: "32px" },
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
