/**
 * One shared Phoenix client for the whole app.
 *
 * Phoenix's public API rate-limits bursts (a page that asks for several marks, candles and funding
 * at once gets 429s). This client runs at most three requests at a time and shares the answer to
 * an identical request made within the last 30 seconds, so opening two pages that need the same
 * mark costs one request. Retries on 429 and 5xx happen inside the engine's reader.
 */
import { PhoenixClient } from "@ballastline/engine";

const TTL_MS = 30_000;
const MAX_IN_FLIGHT = 3;

let inFlight = 0;
const waiting: (() => void)[] = [];
const acquire = () =>
  inFlight < MAX_IN_FLIGHT
    ? (inFlight++, Promise.resolve())
    : new Promise<void>((r) => waiting.push(() => (inFlight++, r())));
const release = () => {
  inFlight--;
  waiting.shift()?.();
};

const cache = new Map<string, { at: number; answer: Promise<{ status: number; text: string }> }>();

async function fetchShared(url: string, init?: RequestInit): Promise<Response> {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < TTL_MS) {
    const r = await hit.answer;
    return new Response(r.text, { status: r.status });
  }
  const answer = (async () => {
    await acquire();
    try {
      const res = await fetch(url, init);
      return { status: res.status, text: await res.text() };
    } finally {
      release();
    }
  })();
  cache.set(url, { at: Date.now(), answer });
  const r = await answer;
  // Do not remember failures: the next caller should try again.
  if (r.status >= 400) cache.delete(url);
  return new Response(r.text, { status: r.status });
}

let shared: PhoenixClient | undefined;
export const phoenix = (): PhoenixClient => (shared ??= new PhoenixClient(fetchShared));
