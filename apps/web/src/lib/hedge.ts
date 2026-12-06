/**
 * Hedge purchase in the browser. Planning and transaction building live in the engine so the
 * agent API quotes and builds exactly what the app does; this file adds wallet signing and
 * the safety net for a purchase that is several transactions long.
 *
 * Before anything is sent, the purchase is written down (what was ordered and what the wallet
 * held). If a transaction fails part-way, `inspectPurchase` compares the wallet with that
 * record and `finishPurchase` sends only the tickets that are still missing.
 */
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey, type Connection, type VersionedTransaction } from "@solana/web3.js";
import {
  buildOrderTransactions,
  fetchPmMarkets,
  HedgeError,
  planHedge,
  resumeStatus,
  ticketAccount,
  tokenBalance,
  usdcBalanceOf,
  type HedgeInput,
  type HedgePlan,
  type PurchaseIntent,
  type ResumeStatus,
  type SizeInput,
  type TicketOrder,
} from "@ballastline/engine";
import { CONFIG } from "./config";
import type { LadderGroup } from "./ladders";

export { HedgeError, planHedge, usdcBalanceOf };
export type { HedgeInput, HedgePlan, PurchaseIntent, ResumeStatus, SizeInput };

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

/** A purchase stopped after it started. The intent says what was ordered; the UI offers to finish it. */
export class PartialPurchaseError extends HedgeError {
  constructor(
    message: string,
    readonly intent: PurchaseIntent,
  ) {
    super(message);
  }
}

// --- Saved purchase intent (this browser only) -------------------------------

const INTENT_KEY = "ballastline.purchase-intent.v1";

export function loadIntent(wallet: string): PurchaseIntent | null {
  try {
    const all = JSON.parse(localStorage.getItem(INTENT_KEY) ?? "{}") as Record<
      string,
      PurchaseIntent
    >;
    return all[wallet] ?? null;
  } catch {
    return null;
  }
}
function storeIntent(i: PurchaseIntent | null, wallet: string) {
  try {
    const all = JSON.parse(localStorage.getItem(INTENT_KEY) ?? "{}") as Record<
      string,
      PurchaseIntent
    >;
    if (i) all[wallet] = i;
    else delete all[wallet];
    localStorage.setItem(INTENT_KEY, JSON.stringify(all));
  } catch {
    // Storage unavailable: the purchase still works, it just cannot be resumed after a reload.
  }
}
export const clearIntent = (wallet: string) => storeIntent(null, wallet);

/**
 * Test hook: `localStorage["ballastline.debug.failAfter"] = "1"` makes a purchase fail after
 * that many transactions have been confirmed, to exercise "Finish my purchase" on purpose.
 * It does nothing unless that key is set.
 */
function debugFailAfter(): number | null {
  try {
    const v = localStorage.getItem("ballastline.debug.failAfter");
    return v === null ? null : Number(v);
  } catch {
    return null;
  }
}

/** Poll for a signature without websockets, with a gentle, slightly randomised interval. */
export async function confirmSignature(conn: Connection, sig: string, timeoutMs = 90_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const { value } = await conn.getSignatureStatuses([sig]);
    const st = value[0];
    if (st?.err) throw new HedgeError(`Transaction failed on chain: ${JSON.stringify(st.err)}`);
    if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized"))
      return;
    await new Promise((r) => setTimeout(r, 1500 + Math.random() * 700));
  }
  throw new HedgeError("Timed out waiting for confirmation. Check the transaction on Explorer.");
}

async function signAll(wallet: SigningWallet, txs: VersionedTransaction[]) {
  if (wallet.signAllTransactions) return wallet.signAllTransactions(txs);
  if (wallet.signTransaction) {
    const out: VersionedTransaction[] = [];
    for (const tx of txs) out.push(await wallet.signTransaction(tx));
    return out;
  }
  throw new HedgeError("This wallet cannot sign transactions.");
}

/** Send signed transactions in order, recording each confirmed signature in the intent. */
async function sendInOrder(
  conn: Connection,
  signed: VersionedTransaction[],
  intent: PurchaseIntent,
  onProgress?: (msg: string) => void,
) {
  const failAfter = debugFailAfter();
  for (let i = 0; i < signed.length; i++) {
    if (failAfter !== null && intent.signatures.length >= failAfter) {
      throw new HedgeError("Simulated failure (debug hook): the connection dropped.");
    }
    onProgress?.(`Sending transaction ${i + 1} of ${signed.length}…`);
    const sig = await conn.sendRawTransaction(signed[i]!.serialize(), { maxRetries: 3 });
    await confirmSignature(conn, sig);
    intent.signatures.push(sig);
    storeIntent(intent, intent.wallet);
  }
}

const whole = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function purchaseHedge(
  conn: Connection,
  wallet: SigningWallet,
  hp: HedgePlan,
  onProgress?: (msg: string) => void,
): Promise<PurchaseResult> {
  const buyer = wallet.publicKey;
  const preUsdc = await usdcBalanceOf(conn, buyer);
  if (preUsdc < hp.plan.maxCostRaw) {
    throw new HedgeError("Not enough mock USDC in this wallet for the maximum cost.");
  }
  const byId = new Map(hp.group.markets.map((m) => [m.rules.pmMarket.toBase58(), m]));
  const ata = (t: HedgePlan["plan"]["tickets"][number]) =>
    ticketAccount(byId.get(t.marketId)!, t.side, buyer);
  // Token balances before buying, so the record shows exactly what this purchase added.
  const pre = await Promise.all(hp.plan.tickets.map((t) => tokenBalance(conn, ata(t))));
  const intent: PurchaseIntent = {
    id: crypto.randomUUID(),
    wallet: buyer.toBase58(),
    createdAt: new Date().toISOString(),
    expiryTs: hp.group.expiryTs,
    preUsdcRaw: preUsdc.toString(),
    maxCostRaw: hp.plan.maxCostRaw.toString(),
    tickets: hp.plan.tickets.map((t, i) => ({
      marketId: t.marketId,
      strike: t.strike,
      side: t.side,
      costRaw: t.costRaw.toString(),
      minOutputRaw: t.minOutputRaw.toString(),
      payoffRaw: t.payoffRaw.toString(),
      computeUnits: hp.computeUnits[t.marketId],
      preBalanceRaw: pre[i]!.toString(),
    })),
    signatures: [],
  };

  const orders: TicketOrder[] = hp.plan.tickets.map((t) => ({
    market: byId.get(t.marketId)!.state,
    side: t.side,
    costRaw: t.costRaw,
    minOutputRaw: t.minOutputRaw,
    computeUnits: hp.computeUnits[t.marketId],
  }));
  const txs = await buildOrderTransactions(conn, buyer, orders);
  onProgress?.(
    `Approve ${txs.length === 1 ? "the transaction" : `${txs.length} transactions`} in your wallet.`,
  );
  // If the wallet declines, nothing has been written down and nothing is sent.
  const signed = await signAll(wallet, txs);

  storeIntent(intent, intent.wallet);
  try {
    await sendInOrder(conn, signed, intent, onProgress);
  } catch (e) {
    // Something may or may not have landed; the intent lets the UI find out and finish safely.
    throw new PartialPurchaseError(whole(e), intent);
  }
  const status = await inspectPurchase(conn, intent);
  clearIntent(intent.wallet);
  return resultFrom(intent, status);
}

/** What the wallet holds now, compared with what the purchase ordered. */
export async function inspectPurchase(
  conn: Connection,
  intent: PurchaseIntent,
): Promise<ResumeStatus> {
  const wallet = new PublicKey(intent.wallet);
  const states = await fetchPmMarkets(
    conn,
    intent.tickets.map((t) => new PublicKey(t.marketId)),
  );
  const balances = await Promise.all(
    intent.tickets.map((t, i) => {
      const m = states[i];
      if (!m) throw new HedgeError("A market in this purchase could not be read. Try again.");
      return tokenBalance(
        conn,
        getAssociatedTokenAddressSync(t.side === "yes" ? m.yesMint : m.noMint, wallet, true),
      );
    }),
  );
  return resumeStatus(intent, balances, await usdcBalanceOf(conn, wallet));
}

function resultFrom(intent: PurchaseIntent, status: ResumeStatus): PurchaseResult {
  return {
    signatures: intent.signatures,
    premiumPaidRaw: status.paidRaw,
    quotedMaxRaw: BigInt(intent.maxCostRaw),
    expiryTs: intent.expiryTs,
    tickets: status.tickets.map((t) => ({
      marketId: t.ticket.marketId,
      strike: t.ticket.strike,
      side: t.ticket.side,
      tokensRaw: t.receivedRaw,
      costRaw: BigInt(t.ticket.costRaw),
    })),
  };
}

/**
 * Send only the tickets the wallet does not hold yet, then report the whole purchase.
 * Tickets that already landed are never sent again.
 */
export async function finishPurchase(
  conn: Connection,
  wallet: SigningWallet,
  intent: PurchaseIntent,
  onProgress?: (msg: string) => void,
): Promise<PurchaseResult> {
  const buyer = wallet.publicKey;
  if (buyer.toBase58() !== intent.wallet) {
    throw new HedgeError("Connect the wallet that started this purchase to finish it.");
  }
  const before = await inspectPurchase(conn, intent);
  if (!before.complete) {
    const ids = before.missing.map((m) => m.ticket.marketId);
    const fresh = await fetchPmMarkets(
      conn,
      ids.map((id) => new PublicKey(id)),
    );
    const orders: TicketOrder[] = before.missing.map((m, i) => {
      const market = fresh[i];
      if (!market) throw new HedgeError("A market in this purchase could not be read. Try again.");
      return {
        market,
        side: m.ticket.side,
        costRaw: BigInt(m.ticket.costRaw),
        minOutputRaw: BigInt(m.ticket.minOutputRaw),
        computeUnits: m.ticket.computeUnits,
      };
    });
    const usdc = await usdcBalanceOf(conn, buyer);
    if (usdc < before.remainingMaxRaw) {
      throw new HedgeError("Not enough mock USDC to finish the purchase.");
    }
    const txs = await buildOrderTransactions(conn, buyer, orders);
    onProgress?.(
      `Approve ${txs.length === 1 ? "the transaction" : `${txs.length} transactions`} for the remaining ${orders.length} ticket${orders.length === 1 ? "" : "s"}.`,
    );
    const signed = await signAll(wallet, txs);
    try {
      await sendInOrder(conn, signed, intent, onProgress);
    } catch (e) {
      throw new PartialPurchaseError(whole(e), intent);
    }
  }
  const status = await inspectPurchase(conn, intent);
  if (!status.complete) {
    throw new PartialPurchaseError("Some tickets are still missing.", intent);
  }
  clearIntent(intent.wallet);
  return resultFrom(intent, status);
}

/** For callers that only need the group type. */
export type { LadderGroup };

export { CONFIG };
