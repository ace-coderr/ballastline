/**
 * Portfolio: what a wallet holds, what it is worth, what can be claimed, and how well each
 * hedge worked. Positions come from chain; the effectiveness report also needs what the person
 * said they were exposed to, which only this browser knows, so purchases save a receipt locally.
 */
import type { Connection, VersionedTransaction } from "@solana/web3.js";
import {
  buildClaimIx,
  fetchSettlementSlots,
  loadPositions,
  packTransactions,
  strikeOf,
  type PositionSide,
  type WalletPosition,
  type Asset,
  type Direction,
} from "@ballastline/engine";
import { confirmSignature, type SigningWallet } from "./hedge";
import type { LadderMarket } from "./ladders";

export type Side = PositionSide;
export type Position = WalletPosition;
export { loadPositions };

export async function claimAll(
  conn: Connection,
  wallet: SigningWallet,
  positions: Position[],
  onProgress?: (msg: string) => void,
): Promise<{ signatures: string[]; claimedRaw: bigint }> {
  const won = positions.filter((p) => p.status === "won");
  if (won.length === 0) throw new Error("Nothing to claim.");
  const groups = [];
  for (const p of won) {
    groups.push([
      await buildClaimIx(conn, {
        signer: wallet.publicKey,
        market: p.market.state,
        amountRaw: p.tokensRaw,
      }),
    ]);
  }
  const { blockhash } = await conn.getLatestBlockhash();
  const txs: VersionedTransaction[] = packTransactions({
    payer: wallet.publicKey,
    blockhash,
    groups,
    groupUnits: groups.map(() => 250_000),
  });
  onProgress?.(
    `Approve ${txs.length === 1 ? "the claim" : `${txs.length} claim transactions`} in your wallet.`,
  );
  const signed = wallet.signAllTransactions
    ? await wallet.signAllTransactions(txs)
    : await Promise.all(txs.map((t) => wallet.signTransaction!(t)));
  const signatures: string[] = [];
  for (const [i, tx] of signed.entries()) {
    onProgress?.(`Sending claim ${i + 1} of ${signed.length}…`);
    const sig = await conn.sendRawTransaction(tx.serialize(), { maxRetries: 3 });
    await confirmSignature(conn, sig);
    signatures.push(sig);
  }
  return { signatures, claimedRaw: won.reduce((a, p) => a + p.claimableRaw, 0n) };
}

// ---------------------------------------------------------------------------
// Receipts (saved in this browser at purchase time)
// ---------------------------------------------------------------------------

export interface ReceiptTicket {
  marketId: string;
  strike: number;
  side: Side;
  /** Tokens actually received, raw. */
  tokensRaw: string;
  costRaw: string;
}

export interface HedgeReceipt {
  id: string;
  wallet: string;
  boughtAt: string;
  asset: Asset;
  direction: Direction;
  quantity: number;
  unit: string;
  /** Exposure in the market's price unit (ounces, barrels, pounds, SOL). */
  underlyingUnits: number;
  spot: number;
  spotSource: string;
  expiryTs: number;
  premiumPaidRaw: string;
  quotedMaxRaw: string;
  signatures: string[];
  tickets: ReceiptTicket[];
}

const KEY = "ballastline.receipts.v1";

export function listReceipts(wallet: string): HedgeReceipt[] {
  try {
    const all = JSON.parse(localStorage.getItem(KEY) ?? "[]") as HedgeReceipt[];
    return all
      .filter((r) => r.wallet === wallet)
      .sort((a, b) => b.boughtAt.localeCompare(a.boughtAt));
  } catch {
    return [];
  }
}

export function saveReceipt(r: HedgeReceipt): void {
  const all = (() => {
    try {
      return JSON.parse(localStorage.getItem(KEY) ?? "[]") as HedgeReceipt[];
    } catch {
      return [];
    }
  })();
  if (!all.some((x) => x.id === r.id)) all.push(r);
  localStorage.setItem(KEY, JSON.stringify(all));
}

// ---------------------------------------------------------------------------
// Hedge effectiveness
// ---------------------------------------------------------------------------

export interface EffectivenessReport {
  receipt: HedgeReceipt;
  settled: boolean;
  /** Settlement reference price (average of the two attested prices), if known. */
  referencePrice: number | null;
  /** What the price move did to the exposure, USD. Negative = cost you / loss; positive = gain. */
  exposureEffectUsd: number | null;
  payoutUsd: number | null;
  premiumUsd: number;
  /** Result of the whole thing: exposure effect + payout - premium. */
  netUsd: number | null;
  /** Share of the exposure loss the hedge payout offset (only when there was a loss). */
  offsetRatio: number | null;
  winners: number;
  tickets: number;
}

export async function buildReports(
  conn: Connection,
  receipts: HedgeReceipt[],
  positionsByMarket: Map<string, LadderMarket>,
): Promise<EffectivenessReport[]> {
  const marketIds = [...new Set(receipts.flatMap((r) => r.tickets.map((t) => t.marketId)))];
  const known = marketIds.filter((id) => positionsByMarket.has(id));
  const slots = await fetchSettlementSlots(
    conn,
    known.map((id) => positionsByMarket.get(id)!.rules.pmMarket),
  );
  const refByMarket = new Map<string, number>();
  known.forEach((id, i) => {
    const s = slots[i]?.settlement;
    if (s) refByMarket.set(id, Number((s.priceAE6 + s.priceBE6) / 2n) / 1e6);
  });

  return receipts.map((r) => {
    const premiumUsd = Number(BigInt(r.premiumPaidRaw)) / 1e6;
    const ms = r.tickets.map((t) => positionsByMarket.get(t.marketId));
    const settled = ms.length > 0 && ms.every((m) => m?.state.resolved === true);
    if (!settled) {
      return {
        receipt: r,
        settled: false,
        referencePrice: null,
        exposureEffectUsd: null,
        payoutUsd: null,
        premiumUsd,
        netUsd: null,
        offsetRatio: null,
        winners: 0,
        tickets: r.tickets.length,
      };
    }
    let payout = 0;
    let winners = 0;
    r.tickets.forEach((t, i) => {
      const m = ms[i]!;
      const winSide: Side = m.state.winningSide === 1 ? "yes" : "no";
      if (t.side === winSide) {
        payout += Number(BigInt(t.tokensRaw)) / 1e6;
        winners++;
      }
    });
    const ref =
      r.tickets.map((t) => refByMarket.get(t.marketId)).find((x) => x !== undefined) ?? null;
    const exposure =
      ref === null
        ? null
        : r.direction === "cost-rises"
          ? -(r.underlyingUnits * (ref - r.spot))
          : -(r.underlyingUnits * (r.spot - ref));
    const net = exposure === null ? null : exposure + payout - premiumUsd;
    const loss = exposure !== null && exposure < 0 ? -exposure : 0;
    return {
      receipt: r,
      settled: true,
      referencePrice: ref,
      exposureEffectUsd: exposure,
      payoutUsd: payout,
      premiumUsd,
      netUsd: net,
      offsetRatio: loss > 0 ? Math.min(payout / loss, 9.99) : null,
      winners,
      tickets: r.tickets.length,
    };
  });
}

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

const csvCell = (v: string | number | null) => {
  const s = v === null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const toCsv = (rows: (string | number | null)[][]) =>
  rows.map((r) => r.map(csvCell).join(",")).join("\n");

export function positionsCsv(positions: Position[]): string {
  return toCsv([
    [
      "market",
      "underlying",
      "strike_usd",
      "side",
      "pays_if",
      "ends_utc",
      "tokens",
      "status",
      "mark_usd",
      "claimable_usd",
    ],
    ...positions.map((p) => [
      p.market.rules.pmMarket.toBase58(),
      p.market.rules.underlying,
      strikeOf(p.market),
      p.side,
      p.side === "yes" ? "price ends at or above strike" : "price ends below strike",
      new Date(p.market.rules.expiryTs * 1000).toISOString(),
      Number(p.tokensRaw) / 1e6,
      p.status,
      p.markUsd.toFixed(6),
      (Number(p.claimableRaw) / 1e6).toFixed(6),
    ]),
  ]);
}

export function reportsCsv(reports: EffectivenessReport[]): string {
  return toCsv([
    [
      "bought_utc",
      "asset",
      "direction",
      "quantity",
      "unit",
      "price_at_purchase",
      "price_source",
      "ends_utc",
      "settled",
      "reference_price",
      "exposure_effect_usd",
      "hedge_payout_usd",
      "premium_usd",
      "net_usd",
      "tickets",
      "winning_tickets",
      "first_signature",
    ],
    ...reports.map((x) => [
      x.receipt.boughtAt,
      x.receipt.asset,
      x.receipt.direction,
      x.receipt.quantity,
      x.receipt.unit,
      x.receipt.spot,
      x.receipt.spotSource,
      new Date(x.receipt.expiryTs * 1000).toISOString(),
      x.settled ? "yes" : "no",
      x.referencePrice,
      x.exposureEffectUsd === null ? null : x.exposureEffectUsd.toFixed(2),
      x.payoutUsd === null ? null : x.payoutUsd.toFixed(2),
      x.premiumUsd.toFixed(2),
      x.netUsd === null ? null : x.netUsd.toFixed(2),
      x.tickets,
      x.winners,
      x.receipt.signatures[0] ?? "",
    ]),
  ]);
}

export function downloadCsv(filename: string, content: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
