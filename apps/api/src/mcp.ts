/**
 * The MCP server. Stateless (one server per request), so it runs on serverless functions.
 *
 * Free tools: profile_exposure, list_ladders, build_hedge_tx, get_positions,
 * get_settlement_status, compare_with_perp.
 * Paid tools (x402, mock USDC on devnet): quote_hedge, implied_distribution. A paid tool called
 * without payment returns the requirements as an error result; the client pays and retries
 * with the payment in `_meta["x402/payment"]` (x402 MCP transport).
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Connection } from "@solana/web3.js";
import type { z } from "zod";
import type { ApiConfig } from "./config";
import { gated } from "./gate";
import * as S from "./schemas";
import {
  buildHedgeTxTool,
  compareWithPerpTool,
  impliedDistributionTool,
  listLaddersTool,
  positionsTool,
  profileExposureTool,
  quoteHedgeTool,
  settlementStatusTool,
  ToolError,
} from "./tools";
import { encodeHeader, type PaymentPayload } from "./x402";

export interface Ctx {
  conn: Connection;
  cfg: ApiConfig;
}

// BigInt-safe JSON (engine values are plain numbers here, but be defensive).
const text = (v: unknown) =>
  JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 2);

const ok = (data: unknown, meta?: Record<string, unknown>): CallToolResult => ({
  content: [{ type: "text", text: text(data) }],
  structuredContent: JSON.parse(text(data)) as Record<string, unknown>,
  ...(meta ? { _meta: meta } : {}),
});

const fail = (message: string): CallToolResult => ({
  isError: true,
  content: [{ type: "text", text: message }],
});

async function guarded(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ToolError) return fail(`${e.code}: ${e.message}`);
    return fail(
      `Something went wrong reading live data: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}

type Extra = { _meta?: Record<string, unknown> | undefined };

function paidTool<T>(
  ctx: Ctx,
  name: string,
  description: string,
  work: (a: T) => Promise<unknown>,
) {
  return async (args: T, extra: Extra): Promise<CallToolResult> =>
    guarded(async () => {
      const payment = extra._meta?.["x402/payment"] as PaymentPayload | undefined;
      const r = await gated(
        ctx.conn,
        ctx.cfg,
        { url: `mcp://tool/${name}`, description, mimeType: "application/json" },
        payment,
        () => work(args),
      );
      if (r.kind === "not-configured")
        return fail("payments_not_configured: this deployment cannot take payments yet.");
      if (r.kind === "payment-required") {
        const body = r.body;
        return {
          isError: true,
          structuredContent: JSON.parse(text(body)) as Record<string, unknown>,
          content: [{ type: "text", text: text(body) }],
        };
      }
      return ok(r.result, { "x402/payment-response": r.settlement });
    });
}

export function buildServer(ctx: Ctx): McpServer {
  const server = new McpServer({ name: "ballastline", version: "0.1.0" });
  const price = `${Number(ctx.cfg.priceRaw) / 1e6} mock USDC`;
  const read = { readOnlyHint: true, openWorldHint: true } as const;

  server.registerTool(
    "profile_exposure",
    {
      title: "Profile a price exposure",
      description:
        "Turn what someone buys or holds (litres of diesel, grams of gold, kg of copper, SOL) into market units, dollars at the live price, a typical swing from real history, and the basis-risk caveat. Free.",
      inputSchema: S.profileShape,
      annotations: read,
    },
    (a) => guarded(async () => ok(await profileExposureTool(ctx.conn, a))),
  );

  server.registerTool(
    "list_ladders",
    {
      title: "List live hedge ladders",
      description:
        "Live strike ladders (one per asset and expiry) with each strike's market-implied chance and pool depth. Says plainly when none is live. Free.",
      inputSchema: S.listShape,
      annotations: read,
    },
    (a) => guarded(async () => ok(await listLaddersTool(ctx.conn, a))),
  );

  server.registerTool(
    "quote_hedge",
    {
      title: "Quote a capped-loss hedge",
      description: `Price a hedge for an exposure: which protection tickets to buy, the exact on-chain cost (the most you can lose), payout, price impact and a payoff table. Costs ${price} via x402.`,
      inputSchema: S.quoteShape,
      annotations: read,
    },
    paidTool(
      ctx,
      "quote_hedge",
      "Priced capped-loss hedge quote",
      (a: z.infer<ReturnType<typeof S.objectOf<typeof S.quoteShape>>>) =>
        quoteHedgeTool(ctx.conn, a),
    ),
  );

  server.registerTool(
    "implied_distribution",
    {
      title: "Market-implied price distribution",
      description: `The probability the prediction markets put on each price band at expiry, with the live spot for reference. Costs ${price} via x402.`,
      inputSchema: S.distributionShape,
      annotations: read,
    },
    paidTool(
      ctx,
      "implied_distribution",
      "Market-implied price distribution",
      (a: z.infer<ReturnType<typeof S.objectOf<typeof S.distributionShape>>>) =>
        impliedDistributionTool(ctx.conn, a),
    ),
  );

  server.registerTool(
    "build_hedge_tx",
    {
      title: "Build unsigned hedge transactions",
      description:
        "Build the unsigned v0 transactions that buy the hedge for a buyer wallet. Returns base64 transactions plus the quote. Never signs or sends. Free.",
      inputSchema: S.buildShape,
    },
    (a) => guarded(async () => ok(await buildHedgeTxTool(ctx.conn, a))),
  );

  server.registerTool(
    "get_positions",
    {
      title: "Wallet positions",
      description:
        "Protection tickets a wallet holds (open, awaiting settlement, won, lost) with mark-to-market and claimable winnings. Free.",
      inputSchema: S.positionsShape,
      annotations: read,
    },
    (a) => guarded(async () => ok(await positionsTool(ctx.conn, a))),
  );

  server.registerTool(
    "get_settlement_status",
    {
      title: "Settlement status",
      description:
        "Where each recent market is in settlement: trading, awaiting proposal, proposed, disputed, escalated, finalized or resolved, with the two price sources, freshness and evidence hash. Free.",
      inputSchema: S.settlementShape,
      annotations: read,
    },
    (a) => guarded(async () => ok(await settlementStatusTool(ctx.conn, a))),
  );

  server.registerTool(
    "compare_with_perp",
    {
      title: "Compare a hedge with a Phoenix perp",
      description:
        "The same exposure as a leveraged Phoenix perpetual: liquidation price, funding cost, how often real history would have liquidated it, next to the capped-loss ticket cost. Free.",
      inputSchema: S.perpShape,
      annotations: read,
    },
    (a) => guarded(async () => ok(await compareWithPerpTool(ctx.conn, a))),
  );

  return server;
}

export { encodeHeader };
