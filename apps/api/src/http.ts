/** Vercel function entry points: CORS, rate limiting, REST routes and the MCP transport. */
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { connectionFor, loadConfig, type ApiConfig } from "./config";
import { gated } from "./gate";
import { buildServer } from "./mcp";
import * as S from "./schemas";
import {
  compareWithPerpTool,
  impliedDistributionTool,
  listLaddersTool,
  profileExposureTool,
  quoteHedgeTool,
  ToolError,
} from "./tools";
import { dripHandler, loadDripConfig } from "./drip";
import { rpcProxy } from "./rpc";
import { loadUsdcDripConfig, usdcDripHandler } from "./usdc-drip";
import { decodeHeader, encodeHeader, PaymentError, type PaymentPayload } from "./x402";

type Req = IncomingMessage & { body?: unknown; query?: Record<string, string | string[]> };

/** Best-effort per-instance limiter. Serverless instances do not share memory, so this only
 *  blunts bursts; the real cost control is that paid calls are paid and free calls are reads. */
const hits = new Map<string, { n: number; reset: number }>();
function limited(ip: string, bucket: string, max: number): boolean {
  const now = Date.now();
  const k = `${bucket}:${ip}`;
  const h = hits.get(k);
  if (!h || h.reset < now) {
    hits.set(k, { n: 1, reset: now + 60_000 });
    if (hits.size > 5000) hits.clear();
    return false;
  }
  return ++h.n > max;
}

function send(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.end(JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
}

function cors(req: Req, res: ServerResponse, cfg: ApiConfig) {
  const origin = req.headers.origin;
  if (origin && cfg.origins.includes(origin)) {
    res.setHeader("access-control-allow-origin", origin);
    res.setHeader("vary", "origin");
  }
  res.setHeader("access-control-allow-methods", "GET,POST,OPTIONS");
  res.setHeader(
    "access-control-allow-headers",
    "content-type,payment-signature,x-payment,mcp-session-id,mcp-protocol-version,accept,solana-client",
  );
  res.setHeader(
    "access-control-expose-headers",
    "payment-required,payment-response,x-payment-response",
  );
}

const NUMERIC = new Set([
  "quantity",
  "horizon_days",
  "hedge_ratio",
  "coverage",
  "budget_usd",
  "leverage",
]);

/** Query strings and JSON bodies arrive loosely typed; make numbers numbers, then validate. */
function parseArgs<T extends z.ZodRawShape>(shape: T, req: Req): z.infer<z.ZodObject<T>> {
  const url = new URL(req.url ?? "/", "http://x");
  const raw: Record<string, unknown> =
    req.method === "POST" && req.body && typeof req.body === "object"
      ? { ...(req.body as Record<string, unknown>) }
      : Object.fromEntries(url.searchParams);
  for (const k of Object.keys(raw)) {
    if (NUMERIC.has(k) && typeof raw[k] === "string" && raw[k] !== "") raw[k] = Number(raw[k]);
  }
  const parsed = S.objectOf(shape).safeParse(raw);
  if (!parsed.success) {
    throw new ToolError(
      parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; "),
      "invalid_input",
    );
  }
  return parsed.data as z.infer<z.ZodObject<T>>;
}

const ipOf = (req: Req) =>
  String(req.headers["x-forwarded-for"] ?? req.socket?.remoteAddress ?? "unknown")
    .split(",")[0]!
    .trim();

async function readBody(req: Req): Promise<unknown> {
  if (req.body !== undefined) return req.body;
  if (req.method !== "POST") return undefined;
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const t = Buffer.concat(chunks).toString("utf8");
  try {
    return t ? JSON.parse(t) : undefined;
  } catch {
    return undefined;
  }
}

export type Route =
  | "health"
  | "rpc"
  | "drip"
  | "usdc-drip"
  | "mcp"
  | "ladders"
  | "exposure"
  | "quote"
  | "distribution"
  | "perp";

export function makeHandler(route: Route) {
  return async (req: Req, res: ServerResponse): Promise<void> => {
    const cfg = loadConfig();
    cors(req, res, cfg);
    if (req.method === "OPTIONS") {
      res.statusCode = 204;
      res.end();
      return;
    }
    const ip = ipOf(req);
    const paid = route === "quote" || route === "distribution";
    const drips = route === "drip" || route === "usdc-drip";
    if (
      limited(
        ip,
        route === "rpc" ? "rpc" : drips ? "drip" : paid ? "paid" : "free",
        route === "rpc" ? 900 : drips ? 6 : paid ? 30 : 120,
      )
    ) {
      send(
        res,
        429,
        { error: "rate_limited", message: "Too many requests; slow down and retry in a minute." },
        { "retry-after": "60" },
      );
      return;
    }
    try {
      req.body = await readBody(req);
      const conn = connectionFor(cfg);

      if (route === "health") {
        send(res, 200, {
          ok: true,
          service: "ballastline-api",
          network: "solana-devnet",
          time: new Date().toISOString(),
          payments: cfg.feePayer ? "enabled" : "not configured",
          drip: loadDripConfig().enabled ? "enabled" : "off",
          usdcDrip: loadUsdcDripConfig(loadDripConfig()).enabled ? "enabled" : "off",
          priceMockUsdc: Number(cfg.priceRaw) / 1e6,
          payTo: cfg.payTo.toBase58(),
          feePayer: cfg.feePayer?.publicKey.toBase58() ?? null,
          tools: [
            "profile_exposure",
            "list_ladders",
            "quote_hedge",
            "implied_distribution",
            "build_hedge_tx",
            "get_positions",
            "get_settlement_status",
            "compare_with_perp",
          ],
        });
        return;
      }

      if (route === "drip") {
        await dripHandler(req, res, conn, loadDripConfig(), send);
        return;
      }

      if (route === "usdc-drip") {
        const drip = loadDripConfig();
        await usdcDripHandler(req, res, conn, drip, loadUsdcDripConfig(drip), send);
        return;
      }

      if (route === "rpc") {
        await rpcProxy(req, res, cfg, send);
        return;
      }

      if (route === "mcp") {
        if (req.method !== "POST") {
          send(res, 405, {
            jsonrpc: "2.0",
            error: { code: -32000, message: "Use POST (stateless streamable HTTP)." },
            id: null,
          });
          return;
        }
        const server = buildServer({ conn, cfg });
        // Stateless: no session id, plain JSON responses.
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
          enableJsonResponse: true,
        } as unknown as ConstructorParameters<typeof StreamableHTTPServerTransport>[0]);
        res.on("close", () => {
          void transport.close();
          void server.close();
        });
        await server.connect(transport);
        await transport.handleRequest(req, res, req.body);
        return;
      }

      if (route === "ladders") {
        send(res, 200, await listLaddersTool(conn, parseArgs(S.listShape, req)));
        return;
      }
      if (route === "exposure") {
        send(res, 200, await profileExposureTool(conn, parseArgs(S.profileShape, req)));
        return;
      }
      if (route === "perp") {
        send(res, 200, await compareWithPerpTool(conn, parseArgs(S.perpShape, req)));
        return;
      }

      // Paid routes: x402 over HTTP (PAYMENT-REQUIRED / PAYMENT-SIGNATURE / PAYMENT-RESPONSE).
      const isQuote = route === "quote";
      const args = isQuote ? parseArgs(S.quoteShape, req) : parseArgs(S.distributionShape, req);
      const host = String(req.headers["x-forwarded-host"] ?? req.headers.host ?? "localhost");
      const resource = {
        url: `https://${host}/api/${route}`,
        description: isQuote
          ? "Priced capped-loss hedge quote"
          : "Market-implied price distribution",
        mimeType: "application/json",
      };
      const header = req.headers["payment-signature"] ?? req.headers["x-payment"];
      const payment = header ? decodeHeader<PaymentPayload>(String(header)) : undefined;
      const r = await gated<unknown>(conn, cfg, resource, payment, () =>
        isQuote
          ? quoteHedgeTool(conn, args as Parameters<typeof quoteHedgeTool>[1])
          : impliedDistributionTool(conn, args as Parameters<typeof impliedDistributionTool>[1]),
      );
      if (r.kind === "not-configured") {
        send(res, 503, {
          error: "payments_not_configured",
          message: "This deployment cannot take payments yet.",
        });
      } else if (r.kind === "payment-required") {
        send(res, 402, r.body, { "payment-required": encodeHeader(r.body) });
      } else {
        send(res, 200, r.result, { "payment-response": encodeHeader(r.settlement) });
      }
    } catch (e) {
      if (e instanceof ToolError) {
        send(res, e.code === "invalid_input" ? 400 : 422, { error: e.code, message: e.message });
      } else if (e instanceof PaymentError) {
        send(res, 400, { error: "payment_error", message: e.message });
      } else {
        console.error(e);
        send(res, 502, {
          error: "upstream_failed",
          message: "Could not read live data (RPC or price source). Try again shortly.",
        });
      }
    }
  };
}
