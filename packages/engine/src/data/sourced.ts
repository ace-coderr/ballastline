/** Every number shown to a user carries where it came from and when. */
export interface Sourced<T> {
  value: T;
  /** Human-readable source, e.g. "Phoenix mark price (GOLD)". */
  source: string;
  /** Exact URL or account the value was read from. */
  url: string;
  /** When we fetched it (ISO 8601). */
  fetchedAt: string;
  /** When the source says it was produced, if it says (ISO 8601). */
  asOf?: string;
  /** True when this is a last-known cached value, not a fresh read. */
  stale?: boolean;
}

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

export class DataError extends Error {
  constructor(
    message: string,
    readonly url: string,
  ) {
    super(message);
    this.name = "DataError";
  }
}

export async function getJson(fetcher: Fetcher, url: string, timeoutMs = 15_000): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetcher(url, {
      signal: ctrl.signal,
      headers: { accept: "application/json" },
    });
    if (!res.ok) throw new DataError(`HTTP ${res.status} from ${url}`, url);
    return await res.json();
  } catch (e) {
    if (e instanceof DataError) throw e;
    throw new DataError(
      `Could not read ${url}: ${e instanceof Error ? e.message : String(e)}`,
      url,
    );
  } finally {
    clearTimeout(timer);
  }
}

/** Require a finite positive-or-zero number; never coerce silently. */
export function num(v: unknown, label: string, url = ""): number {
  const n = typeof v === "string" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isFinite(n)) {
    throw new DataError(`Expected a number for ${label}, got ${JSON.stringify(v)}`, url);
  }
  return n;
}

export function rec(v: unknown, label: string, url = ""): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) {
    throw new DataError(`Expected an object for ${label}`, url);
  }
  return v as Record<string, unknown>;
}

export function arr(v: unknown, label: string, url = ""): unknown[] {
  if (!Array.isArray(v)) throw new DataError(`Expected an array for ${label}`, url);
  return v;
}
