/** Thin component layer. All visuals live in design/global.css and design/tokens.ts. */
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { useSeen } from "../lib/reveal";
import { fmtIso } from "../lib/format";

export function Button({
  variant = "primary",
  small,
  busy,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "danger";
  small?: boolean;
  busy?: boolean;
}) {
  const cls = ["btn", variant === "primary" ? "" : variant, small ? "small" : ""]
    .filter(Boolean)
    .join(" ");
  return (
    <button className={cls} {...rest} disabled={rest.disabled || busy}>
      {busy && <span className="spinner" aria-hidden />}
      {children}
    </button>
  );
}

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  const [ref, seen] = useSeen<HTMLElement>();
  return (
    <section ref={ref} className={`card reveal${seen ? " in" : ""} ${className}`}>
      {children}
    </section>
  );
}

/** The heading block at the top of every page: gradient eyebrow, big heading, muted lead. */
export function PageHeader({
  eyebrow,
  title,
  children,
}: {
  eyebrow: string;
  title: string;
  children?: ReactNode;
}) {
  return (
    <header className="page-head fade-in">
      <p className="eyebrow">{eyebrow}</p>
      <h1>{title}</h1>
      {children && <p>{children}</p>}
    </header>
  );
}

export function Field({
  label,
  hint,
  htmlFor,
  children,
}: {
  label: string;
  hint?: string;
  htmlFor: string;
  children: ReactNode;
}) {
  return (
    <div className="field">
      <label htmlFor={htmlFor}>{label}</label>
      {children}
      {hint && <span className="hint">{hint}</span>}
    </div>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Badge({
  tone = "neutral",
  children,
}: {
  tone?: "neutral" | "success" | "warning" | "danger" | "info";
  children: ReactNode;
}) {
  return <span className={`badge ${tone === "neutral" ? "" : tone}`}>{children}</span>;
}

export function Notice({
  tone = "info",
  title,
  children,
}: {
  tone?: "info" | "warning" | "danger" | "success";
  title?: string;
  children: ReactNode;
}) {
  return (
    <div className={`notice ${tone}`} role={tone === "danger" ? "alert" : "status"}>
      {title && <strong>{title} </strong>}
      {children}
    </div>
  );
}

export function Stat({
  label,
  value,
  source,
}: {
  label: string;
  value: ReactNode;
  /** Where the number came from and when. */
  source?: string;
}) {
  return (
    <div className="stat">
      <div className="label">{label}</div>
      <div className="value">{value}</div>
      {source && <div className="src">{source}</div>}
    </div>
  );
}

/** "Source name, read 14:03:22" under a number. */
export function sourceLine(source: string, fetchedAt: string, stale?: boolean): string {
  return `${source}, read ${fmtIso(fetchedAt)}${stale ? " (STALE)" : ""}`;
}

export function Spinner({ label }: { label?: string }) {
  return (
    <span className="row" role="status">
      <span className="spinner" aria-hidden />
      {label && <span className="muted">{label}</span>}
    </span>
  );
}

export function Skeleton({ width = 80 }: { width?: number }) {
  return <span className="skeleton" style={{ minWidth: width }} aria-hidden />;
}

export function EmptyState({
  title,
  children,
  action,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="card fade-in" style={{ textAlign: "center" }}>
      <h3>{title}</h3>
      {children && <p className="muted">{children}</p>}
      {action}
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <Notice tone="danger" title="Something went wrong.">
      <span>{message}</span>
      {onRetry && (
        <>
          {" "}
          <Button variant="secondary" small onClick={onRetry}>
            Try again
          </Button>
        </>
      )}
    </Notice>
  );
}

export function Countdown({ seconds }: { seconds: number }) {
  const s = Math.max(0, seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const text =
    h > 0 ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}m ${String(sec).padStart(2, "0")}s`;
  return <span className="mono">{text}</span>;
}
