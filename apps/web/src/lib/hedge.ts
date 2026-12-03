/**
 * Hedge planning and purchase. Pure orchestration over the engine: no UI here.
 *
 *   plan   = live price + on-chain ladder state -> solveLadder -> exact on-chain quote
 *   buy    = packed v0 transactions signed by the visitor's wallet
 */
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  VersionedTransaction,
  type Connection,
  type PublicKey,
  type TransactionInstruction,
} from "@solana/web3.js";
import {
  ASSETS,
  buildBuyIx,
  buyerAtaIxs,
  DEVNET_USDC_MINT,
  describePlan,
  IMPACT_LIMIT,
  sizeForImpactLimit,
  feeAtaIxs,
  PhoenixClient,
  packTransactions,
  profileExposure,
  selectRungs,
  simulateBuyQuote,
  solveLadder,
  tokenBalance,
  type Asset,
  type Direction,
  type Exposure,
  type LadderPlan,
  type LadderRequest,
  type Rung,
  type Sourced,
  type Ticket,
} from "@ballastline/engine";
import { CONFIG } from "./config";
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
   * Set when the order is large for the pools: the largest share of the full exposure that
   * stays under the impact limit. fraction 0 means even a small order is too big for these pools.
   */
  suggestion: { fraction: number; maxCostRaw: bigint } | null;
}

export class HedgeError extends Error {}

const SLIPPAGE_BPS = 300;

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
      refined.push({
        ...t,
        costRaw: cost,
        payoffRaw: sim.tokensOutRaw,
        minOutputRaw: (sim.tokensOutRaw * BigInt(10_000 - SLIPPAGE_BPS)) / 10_000n,
      });
    } catch {
      exact = false;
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
    suggestion,
  };
}

/** Wallet functions the purchase needs (a subset of the wallet-adapter API). */
export interface SigningWallet {
  publicKey: PublicKey;
  signAllTransactions?: (<T extends VersionedTransaction>(txs: T[]) => Promise<T[]>) | undefined;
  signTransaction?: (<T extends VersionedTransaction>(tx: T) => Promise<T>) | undefined;
}

export interface PurchaseResult {
  signatures: string[];
  premiumPaidRaw: bigint;
  /** The maximum cost that was quoted when the purchase started (frozen, not re-priced). */
  quotedMaxRaw: bigint;
  /** When the tickets end, so the receipt does not depend on the live plan on screen. */
  expiryTs: number;
  /** Tokens this purchase actually added, per ticket. */
  tickets: {
    marketId: string;
    strike: number;
    side: "yes" | "no";
    tokensRaw: bigint;
    costRaw: bigint;
  }[];
}

export async function usdcBalanceOf(conn: Connection, owner: PublicKey): Promise<bigint> {
  return tokenBalance(conn, getAssociatedTokenAddressSync(DEVNET_USDC_MINT, owner, true));
}

/** Poll for a signature without websockets (public RPC rate limits websockets hard). */
export async function confirmSignature(conn: Connection, sig: string, timeoutMs = 90_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const { value } = await conn.getSignatureStatuses([sig]);
    const st = value[0];
    if (st?.err) throw new HedgeError(`Transaction failed on chain: ${JSON.stringify(st.err)}`);
    if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized"))
      return;
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw new HedgeError("Timed out waiting for confirmation. Check the transaction on Explorer.");
}

export async function purchaseHedge(
  conn: Connection,
  wallet: SigningWallet,
  hp: HedgePlan,
  onProgress?: (msg: string) => void,
): Promise<PurchaseResult> {
  const buyer = wallet.publicKey;
  const before = await usdcBalanceOf(conn, buyer);
  if (before < hp.plan.maxCostRaw) {
    throw new HedgeError("Not enough mock USDC in this wallet for the maximum cost.");
  }
  const byId = new Map(hp.group.markets.map((m) => [m.rules.pmMarket.toBase58(), m]));
  // Token balances before buying, so the receipt records exactly what this purchase added.
  const preTickets = await Promise.all(
    hp.plan.tickets.map((t) => tokenBalance(conn, ticketAta(byId.get(t.marketId)!, t.side, buyer))),
  );
  const groups: TransactionInstruction[][] = [];
  for (const t of hp.plan.tickets) {
    const m = byId.get(t.marketId)!;
    groups.push([
      ...buyerAtaIxs(buyer, buyer, m.state),
      ...feeAtaIxs(buyer, m.state),
      await buildBuyIx(conn, {
        signer: buyer,
        market: m.state,
        side: t.side,
        mode: "buy",
        amountInRaw: t.costRaw,
        minOutputRaw: t.minOutputRaw,
      }),
    ]);
  }
  const { blockhash } = await conn.getLatestBlockhash();
  const txs = packTransactions({ payer: buyer, blockhash, groups });
  onProgress?.(
    `Approve ${txs.length === 1 ? "the transaction" : `${txs.length} transactions`} in your wallet.`,
  );

  let signed: VersionedTransaction[];
  if (wallet.signAllTransactions) {
    signed = await wallet.signAllTransactions(txs);
  } else if (wallet.signTransaction) {
    signed = [];
    for (const tx of txs) signed.push(await wallet.signTransaction(tx));
  } else {
    throw new HedgeError("This wallet cannot sign transactions.");
  }

  const signatures: string[] = [];
  for (let i = 0; i < signed.length; i++) {
    onProgress?.(`Sending transaction ${i + 1} of ${signed.length}…`);
    const sig = await conn.sendRawTransaction(signed[i]!.serialize(), { maxRetries: 3 });
    await confirmSignature(conn, sig);
    signatures.push(sig);
  }
  const after = await usdcBalanceOf(conn, buyer);
  const post = await Promise.all(
    hp.plan.tickets.map((t) => tokenBalance(conn, ticketAta(byId.get(t.marketId)!, t.side, buyer))),
  );
  return {
    signatures,
    premiumPaidRaw: before - after,
    quotedMaxRaw: hp.plan.maxCostRaw,
    expiryTs: hp.group.expiryTs,
    tickets: hp.plan.tickets.map((t, i) => ({
      marketId: t.marketId,
      strike: t.strike,
      side: t.side,
      tokensRaw: post[i]! - preTickets[i]!,
      costRaw: t.costRaw,
    })),
  };
}

const ticketAta = (m: LadderGroup["markets"][number], side: "yes" | "no", owner: PublicKey) =>
  getAssociatedTokenAddressSync(side === "yes" ? m.state.yesMint : m.state.noMint, owner, true);

export { CONFIG };
