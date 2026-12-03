/**
 * JSON-RPC proxy to the devnet RPC provider, so the browser never holds the provider's key
 * and a visitor's page is not throttled by the shared public endpoint.
 *
 * Only a fixed list of read and send methods is forwarded, `getProgramAccounts` only for our
 * two programs, batches are capped, and bodies are small. Upstream status codes (including
 * 429) pass through so the client's backoff still works.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { PM_AMM_PROGRAM_ID, SETTLER_PROGRAM_ID } from "@ballastline/engine";
import type { ApiConfig } from "./config";

const ALLOWED = new Set([
  "getLatestBlockhash",
  "getBlockHeight",
  "getSlot",
  "isBlockhashValid",
  "getAccountInfo",
  "getMultipleAccounts",
  "getProgramAccounts",
  "getBalance",
  "getTokenAccountBalance",
  "getTokenAccountsByOwner",
  "getTokenSupply",
  "getSignatureStatuses",
  "getSignaturesForAddress",
  "getTransaction",
  "sendTransaction",
  "simulateTransaction",
  "getMinimumBalanceForRentExemption",
  "getFeeForMessage",
  "getRecentPrioritizationFees",
  "getVersion",
]);

const MAX_BATCH = 25;
const MAX_BODY_CHARS = 120_000;

interface RpcCall {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

type Send = (
  res: ServerResponse,
  status: number,
  body: unknown,
  headers?: Record<string, string>,
) => void;

export function rejection(call: RpcCall): string | null {
  if (typeof call !== "object" || call === null || typeof call.method !== "string")
    return "not a JSON-RPC call";
  if (!ALLOWED.has(call.method)) return `method ${call.method} is not allowed`;
  if (call.method === "getProgramAccounts") {
    const program = Array.isArray(call.params) ? call.params[0] : undefined;
    const ours = [PM_AMM_PROGRAM_ID.toBase58(), SETTLER_PROGRAM_ID.toBase58()];
    if (typeof program !== "string" || !ours.includes(program))
      return "getProgramAccounts is only allowed for the Ballastline and pm-AMM programs";
  }
  return null;
}

export async function rpcProxy(
  req: IncomingMessage & { body?: unknown },
  res: ServerResponse,
  cfg: ApiConfig,
  send: Send,
): Promise<void> {
  if (req.method !== "POST") {
    send(res, 405, { error: "use_post" });
    return;
  }
  const body = req.body;
  const raw = JSON.stringify(body ?? null);
  if (raw.length > MAX_BODY_CHARS) {
    send(res, 413, { error: "body_too_large" });
    return;
  }
  const calls: RpcCall[] = Array.isArray(body) ? (body as RpcCall[]) : [body as RpcCall];
  if (calls.length === 0 || calls.length > MAX_BATCH) {
    send(res, 400, { error: "bad_batch", message: `Send 1 to ${MAX_BATCH} calls.` });
    return;
  }
  for (const c of calls) {
    const why = rejection(c);
    if (why) {
      send(res, 403, {
        jsonrpc: "2.0",
        id: (c as RpcCall)?.id ?? null,
        error: { code: -32601, message: why },
      });
      return;
    }
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 25_000);
  try {
    const up = await fetch(cfg.rpc, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: raw,
      signal: ctrl.signal,
    });
    const text = await up.text();
    res.statusCode = up.status;
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.setHeader("cache-control", "no-store");
    res.end(text);
  } catch {
    send(res, 502, { error: "upstream_unavailable", message: "The RPC provider did not answer." });
  } finally {
    clearTimeout(timer);
  }
}
