/**
 * Resilient RPC for the browser.
 *
 * Requests go to the Ballastline RPC proxy first (the provider's key lives only on the server),
 * and to the public devnet endpoint only if the proxy keeps failing. Every request is retried
 * with exponential backoff and jitter on 429/5xx and network errors, and at most a few run at
 * once so a page that reads many accounts does not trip rate limits by itself.
 */
export const RETRYABLE = new Set([408, 425, 429, 500, 502, 503, 504]);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Delay before retry `attempt` (0-based): 400ms, 800ms, 1.6s ... with up to 50% jitter. */
export const backoffMs = (attempt: number, rand = Math.random) =>
  Math.round(400 * 2 ** attempt * (0.75 + rand() * 0.5));

export interface ResilientOptions {
  endpoints: string[];
  /** Attempts per endpoint. */
  attempts?: number;
  /** Requests allowed in flight at once. */
  concurrency?: number;
  fetcher?: typeof fetch;
  wait?: (ms: number) => Promise<void>;
}

export function resilientFetch(opts: ResilientOptions): typeof fetch {
  const attempts = opts.attempts ?? 4;
  const fetcher = opts.fetcher ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const wait = opts.wait ?? sleep;
  const limit = opts.concurrency ?? 6;
  let inFlight = 0;
  const queue: (() => void)[] = [];
  const acquire = () =>
    inFlight < limit
      ? (inFlight++, Promise.resolve())
      : new Promise<void>((r) => queue.push(() => (inFlight++, r())));
  const release = () => {
    inFlight--;
    queue.shift()?.();
  };

  return async (_input, init) => {
    await acquire();
    try {
      let last: Response | Error | undefined;
      for (const [e, endpoint] of opts.endpoints.entries()) {
        // The proxy gets the full retry budget; a fallback gets fewer so a dead one fails fast.
        const tries = e === 0 ? attempts : Math.max(2, attempts - 1);
        for (let a = 0; a < tries; a++) {
          if (a > 0) await wait(backoffMs(a - 1));
          try {
            const res = await fetcher(endpoint, init);
            if (!RETRYABLE.has(res.status)) return res;
            last = res;
          } catch (err) {
            last = err instanceof Error ? err : new Error(String(err));
          }
        }
      }
      if (last instanceof Response) return last;
      throw last ?? new Error("RPC unavailable");
    } finally {
      release();
    }
  };
}
