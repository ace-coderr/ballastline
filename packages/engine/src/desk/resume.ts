/**
 * Finishing a purchase that stopped part-way.
 *
 * A hedge is several tickets sent as several transactions. If one fails (an RPC error, a closed
 * tab), some tickets are held and some are not. Before sending anything again we compare the
 * wallet's token balances with the balances recorded before the purchase started: a ticket
 * counts as held if the wallet received at least the minimum it was ordered with. Only the
 * tickets that are not held are ever re-sent, so a purchase is never bought twice.
 */

export interface IntentTicket {
  marketId: string;
  strike: number;
  side: "yes" | "no";
  /** Premium for this ticket (raw USDC), including pm-AMM's fee. */
  costRaw: string;
  /** Fewest tokens the swap accepts; tokens received at or above this mean it landed. */
  minOutputRaw: string;
  /** Tokens the quote promised (payout in raw USDC). */
  payoffRaw: string;
  /** Compute units this ticket's swap was measured to need (so a resume packs it the same way). */
  computeUnits?: number | undefined;
  /** The wallet's balance of this ticket's token before the purchase started. */
  preBalanceRaw: string;
}

export interface PurchaseIntent {
  id: string;
  wallet: string;
  createdAt: string;
  expiryTs: number;
  /** The wallet's USDC before the purchase started. */
  preUsdcRaw: string;
  /** The most the whole purchase could cost, as quoted. */
  maxCostRaw: string;
  tickets: IntentTicket[];
  /** Signatures of the transactions that were confirmed so far. */
  signatures: string[];
}

export interface TicketStatus {
  ticket: IntentTicket;
  /** Tokens received since the purchase started. */
  receivedRaw: bigint;
  held: boolean;
}

export interface ResumeStatus {
  tickets: TicketStatus[];
  held: TicketStatus[];
  missing: TicketStatus[];
  /** Exact USDC spent so far (balance before minus balance now). */
  paidRaw: bigint;
  /** Most that finishing the purchase could still cost: the quoted cost of the missing tickets. */
  remainingMaxRaw: bigint;
  complete: boolean;
}

/**
 * @param balancesNow the wallet's token balance for each ticket, in the same order as `intent.tickets`
 * @param usdcNowRaw the wallet's USDC now
 */
export function resumeStatus(
  intent: PurchaseIntent,
  balancesNow: bigint[],
  usdcNowRaw: bigint,
): ResumeStatus {
  if (balancesNow.length !== intent.tickets.length) {
    throw new RangeError("Need one balance per ticket");
  }
  const tickets = intent.tickets.map((ticket, i) => {
    const receivedRaw = balancesNow[i]! - BigInt(ticket.preBalanceRaw);
    return { ticket, receivedRaw, held: receivedRaw >= BigInt(ticket.minOutputRaw) };
  });
  const held = tickets.filter((t) => t.held);
  const missing = tickets.filter((t) => !t.held);
  return {
    tickets,
    held,
    missing,
    paidRaw: BigInt(intent.preUsdcRaw) - usdcNowRaw,
    remainingMaxRaw: missing.reduce((a, t) => a + BigInt(t.ticket.costRaw), 0n),
    complete: missing.length === 0,
  };
}
