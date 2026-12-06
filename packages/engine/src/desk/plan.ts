/**
 * Hedge planning and purchase transactions. Pure orchestration over the engine, shared by
 * the web app and the agent API so both quote and build exactly the same hedge.
 *
 *   plan   = live price + on-chain ladder state -> solveLadder -> exact on-chain quote
 *   build  = packed v0 transactions the buyer signs (nothing here signs anything)
 */
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import type {
  Connection,
  PublicKey,
  TransactionInstruction,
  VersionedTransaction,
} from "@solana/web3.js";
import {
  buildBuyIx,
  buyerAtaIxs,
  feeAtaIxs,
  simulateBuyQuote,
  tokenBalance,
  type PmMarketState,
} from "../chain/pmamm";
import { DEVNET_USDC_MINT } from "../chain/constants";
import { PhoenixClient } from "../data/phoenix";
import type { Sourced } from "../data/sourced";
import { ASSETS, profileExposure, type Asset, type Direction, type Exposure } from "../exposure";
import {
  describePlan,
  IMPACT_LIMIT,
  selectRungs,
  sizeForImpactLimit,
  solveLadder,
  type LadderPlan,
  type LadderRequest,
  type Rung,
  type Ticket,
} from "../ladder";
import { packTransactions } from "../txpack";
import type { LadderGroup } from "./ladders";

export type SizeInput = { kind: "coverage"; fraction: number } | { kind: "budget"; maxUsd: number };

export interface HedgeInput {
  asset: Asset;
  quantity: number;
  unit: string;
  direction: Direction;
  size: SizeInput;
  group: LadderGroup;
  /** Who to simulate as: the visitor if they hold enough mock USDC, else the public quoter. */
  quoter: PublicKey;
}

export interface HedgePlan {
  exposure: Exposure;
  spot: Sourced<number>;
  plan: LadderPlan;
  /** True when every ticket was priced by simulating the real swap on chain. */
  exact: boolean;
  notes: string[];
  /** Wall-clock time the plan was priced. */
  pricedAt: string;
  group: LadderGroup;
  protect: "rise" | "fall";
  /**
   * Compute units each ticket's swap needs (market id -> units), measured by the same simulation
   * that priced it. A swap on a deep, long-dated pool costs 700k to 750k units, more than the
   * 650k we once assumed, so the budget is measured, not guessed.
   */
  computeUnits: Record<string, number>;
  /**
   * Set when the order is large for the pools: the largest share of the full exposure that
   * stays under the impact limit. fraction 0 means even a small order is too big for these pools.
   */
  suggestion: { fraction: number; maxCostRaw: bigint } | null;
}

export class HedgeError extends Error {}

export const SLIPPAGE_BPS = 300;

/** Used when a ticket could not be simulated: the largest swap we have measured, plus room. */
const FALLBACK_SWAP_UNITS = 900_000;
/** A measured swap plus 6% for the small change in price between pricing and sending. */
const unitsWithMargin = (consumed: number) =>
  consumed > 0 ? Math.min(1_300_000, Math.ceil(consumed * 1.06)) : FALLBACK_SWAP_UNITS;

export async function planHedge(conn: Connection, input: HedgeInput): Promise<HedgePlan> {
  const spec = ASSETS[input.asset];
  const spot = await new PhoenixClient().markPrice(spec.phoenixSymbol);
  const secs = Math.max(0, input.group.expiryTs - Math.floor(Date.now() / 1000));
  const exposure = profileExposure(
    {
      asset: input.asset,
      quantity: input.quantity,
      unit: input.unit,
      direction: input.direction,
      horizonDays: Math.max(secs / 86_400, 1 / 1440),
    },
    spot.value,
  );
  const protect = input.direction === "cost-rises" ? "rise" : "fall";

  const nowSec = Math.floor(Date.now() / 1000);
  const funded = input.group.markets.filter((m) => m.funded);
  if (funded.length < 2)
    throw new HedgeError("This ladder does not have enough funded strikes yet.");
  const rungs: Rung[] = funded.map((m) => ({
    strike: Number(m.rules.strikeE6) / 1e6,
    marketId: m.rules.pmMarket.toBase58(),
    reserves: {
      reserveYes: m.state.reserveYes,
      reserveNo: m.state.reserveNo,
      lEff: m.state.lZero * Math.sqrt(Math.max(m.state.endTs - nowSec, 1)),
    },
    yesPrice: m.yesPrice,
  }));

  const req: LadderRequest = {
    units: exposure.underlyingUnits,
    protect,
    spot: spot.value,
    rungs,
    mode:
      input.size.kind === "coverage"
        ? { kind: "coverage", fraction: input.size.fraction }
        : { kind: "budget", maxCostRaw: BigInt(Math.floor(input.size.maxUsd * 1_000_000)) },
    maxRungs: 5,
    slippageBps: SLIPPAGE_BPS,
  };
  let plan: LadderPlan;
  try {
    plan = solveLadder(req);
  } catch (e) {
    throw new HedgeError(e instanceof Error ? e.message : String(e));
  }

  // Replace model numbers with exact on-chain quotes where possible.
  const byId = new Map(funded.map((m) => [m.rules.pmMarket.toBase58(), m]));
  const refined: Ticket[] = [];
  const computeUnits: Record<string, number> = {};
  const notes: string[] = [];
  let exact = true;
  for (const t of plan.tickets) {
    const m = byId.get(t.marketId)!;
    try {
      let cost = t.costRaw;
      let sim = await simulateBuyQuote(conn, m.state, t.side, cost, input.quoter);
      if (sim.tokensOutRaw < t.payoffRaw) {
        // Chain returns slightly less than the model: spend proportionally more to hit the target payout.
        cost = (cost * t.payoffRaw) / sim.tokensOutRaw + 1n;
        sim = await simulateBuyQuote(conn, m.state, t.side, cost, input.quoter);
      }
      computeUnits[t.marketId] = unitsWithMargin(sim.unitsConsumed);
      refined.push({
        ...t,
        costRaw: cost,
        payoffRaw: sim.tokensOutRaw,
        minOutputRaw: (sim.tokensOutRaw * BigInt(10_000 - SLIPPAGE_BPS)) / 10_000n,
      });
    } catch {
      exact = false;
      computeUnits[t.marketId] = FALLBACK_SWAP_UNITS;
      notes.push(
        `Strike ${t.strike}: exact on-chain pricing was not available, so this line is an estimate.`,
      );
      refined.push(t);
    }
  }
  const kept = new Set(refined.map((t) => t.marketId));
  const chosen = selectRungs(
    rungs.filter((r) => kept.has(r.marketId)),
    protect,
    spot.value,
    req.maxRungs,
  );
  const final = describePlan(req, chosen, refined, plan.coverage);
  // If the order is large for the pools, find the largest size that stays under the impact limit.
  let suggestion: HedgePlan["suggestion"] = null;
  if (final.maxImpact > IMPACT_LIMIT) {
    const fit = sizeForImpactLimit(req, IMPACT_LIMIT);
    suggestion = fit
      ? { fraction: fit.fraction, maxCostRaw: fit.plan.maxCostRaw }
      : { fraction: 0, maxCostRaw: 0n };
  }
  return {
    exposure,
    spot,
    plan: final,
    exact,
    notes,
    pricedAt: new Date().toISOString(),
    group: input.group,
    protect,
    computeUnits,
    suggestion,
  };
}

const ticketAta = (m: LadderGroup["markets"][number], side: "yes" | "no", owner: PublicKey) =>
  getAssociatedTokenAddressSync(side === "yes" ? m.state.yesMint : m.state.noMint, owner, true);

/** Token account for a ticket's position, exported so callers can read balances. */
export const ticketAccount = ticketAta;

export async function usdcBalanceOf(conn: Connection, owner: PublicKey): Promise<bigint> {
  return tokenBalance(conn, getAssociatedTokenAddressSync(DEVNET_USDC_MINT, owner, true));
}

export interface TicketOrder {
  market: PmMarketState;
  side: "yes" | "no";
  costRaw: bigint;
  minOutputRaw: bigint;
  /** Compute units this swap needs. Defaults to the packer's own estimate. */
  computeUnits?: number | undefined;
}

/**
 * Pack buy orders into v0 transactions with the buyer as fee payer: one group of instructions
 * per ticket, as many per transaction as fit. Nothing here signs or sends.
 */
export async function buildOrderTransactions(
  conn: Connection,
  buyer: PublicKey,
  orders: TicketOrder[],
  blockhash?: string,
): Promise<VersionedTransaction[]> {
  const groups: TransactionInstruction[][] = [];
  for (const o of orders) {
    groups.push([
      ...buyerAtaIxs(buyer, buyer, o.market),
      ...feeAtaIxs(buyer, o.market),
      await buildBuyIx(conn, {
        signer: buyer,
        market: o.market,
        side: o.side,
        mode: "buy",
        amountInRaw: o.costRaw,
        minOutputRaw: o.minOutputRaw,
      }),
    ]);
  }
  const hash = blockhash ?? (await conn.getLatestBlockhash()).blockhash;
  return packTransactions({
    payer: buyer,
    blockhash: hash,
    groups,
    groupUnits: orders.map((o) => o.computeUnits ?? FALLBACK_SWAP_UNITS),
  });
}

/** The unsigned purchase for a plan. The caller (a wallet, or an agent signer) signs and sends. */
export async function buildPurchaseTransactions(
  conn: Connection,
  buyer: PublicKey,
  hp: HedgePlan,
): Promise<VersionedTransaction[]> {
  const byId = new Map(hp.group.markets.map((m) => [m.rules.pmMarket.toBase58(), m]));
  return buildOrderTransactions(
    conn,
    buyer,
    hp.plan.tickets.map((t) => ({
      market: byId.get(t.marketId)!.state,
      side: t.side,
      costRaw: t.costRaw,
      minOutputRaw: t.minOutputRaw,
      computeUnits: hp.computeUnits[t.marketId],
    })),
  );
}
