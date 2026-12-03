/**
 * Hedge purchase in the browser. Planning and transaction building live in the engine so the
 * agent API quotes and builds exactly what the app does; this file adds wallet signing.
 */
import type { Connection, PublicKey, VersionedTransaction } from "@solana/web3.js";
import {
  buildPurchaseTransactions,
  HedgeError,
  planHedge,
  ticketAccount,
  tokenBalance,
  usdcBalanceOf,
  type HedgeInput,
  type HedgePlan,
  type SizeInput,
} from "@ballastline/engine";
import { CONFIG } from "./config";

export { HedgeError, planHedge, usdcBalanceOf };
export type { HedgeInput, HedgePlan, SizeInput };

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
  const ata = (t: HedgePlan["plan"]["tickets"][number]) =>
    ticketAccount(byId.get(t.marketId)!, t.side, buyer);
  const preTickets = await Promise.all(hp.plan.tickets.map((t) => tokenBalance(conn, ata(t))));
  const txs = await buildPurchaseTransactions(conn, buyer, hp);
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
  const post = await Promise.all(hp.plan.tickets.map((t) => tokenBalance(conn, ata(t))));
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

export { CONFIG };
