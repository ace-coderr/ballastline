/**
 * Ladder solver.
 *
 * Every ladder market is "price at expiry >= strike K" (YES pays if so).
 *  - Protect against a price RISE: buy YES on rungs at/above spot.
 *  - Protect against a price FALL: buy NO (pays if price < K) on rungs at/below spot.
 *
 * With strikes K_1..K_n and n_i tokens per rung (1 token pays 1 USD), the
 * payoff is a staircase. Sizing n_i = Q * width_i, where width_i is the half
 * distance to each neighbouring strike, makes the staircase track
 * Q * (S - attachment) to within Q * width / 2 on either side.
 */
import { estimateBuyTokens, type TicketSide } from "./chain/pmamm";

export type { TicketSide };

export interface Rung {
  /** Strike in USD (price units of the underlying). */
  strike: number;
  /** Opaque id the caller uses to find the market again (pubkey base58). */
  marketId: string;
  /** Reserves and effective liquidity at quote time (float, for estimates). */
  reserves: { reserveYes: number; reserveNo: number; lEff: number };
  /** Market-implied probability that price >= strike (YES price). */
  yesPrice: number;
}

export type Protect = "rise" | "fall";

export type SizeMode =
  { kind: "coverage"; fraction: number } | { kind: "budget"; maxCostRaw: bigint };

export interface LadderRequest {
  /** Underlying units to protect (Q). */
  units: number;
  protect: Protect;
  spot: number;
  rungs: Rung[];
  mode: SizeMode;
  /** How many rungs to use (more = smoother payoff, more transactions). */
  maxRungs: number;
  /** Extra cushion below the quoted token amount, in bps. */
  slippageBps: number;
  /**
   * Skip rungs whose ticket has less than this chance of paying (default 5%).
   * pm-AMM cannot sell meaningful size out of very one-sided pools.
   */
  minChance?: number;
}

export interface Ticket {
  marketId: string;
  strike: number;
  side: TicketSide;
  /** Payoff if it wins, in raw USDC (1 token = 1 USDC = 1_000_000 raw). */
  payoffRaw: bigint;
  /** USDC to spend (includes pm-AMM's 2% fee), raw. */
  costRaw: bigint;
  /** Smallest token amount we accept on chain, raw. */
  minOutputRaw: bigint;
  /** Market-implied chance this ticket pays (0..1). */
  impliedChance: number;
}

export interface PayoffRow {
  price: number;
  /** Extra cost (rise) or lost value (fall) vs today if nothing is hedged, USD. Negative = gain. */
  exposureLossUsd: number;
  hedgePayoutUsd: number;
  /** Net result after hedge payout and premium, relative to today. */
  netUsd: number;
}

/** Impact above this earns a warning. */
export const IMPACT_WARN = 0.1;
/** Default ceiling when sizing an order: tickets may cost at most this much over the market's price. */
export const IMPACT_LIMIT = 0.15;
/** Above this, the user must tick a box to proceed. */
export const IMPACT_CONFIRM = 0.3;

/**
 * How much more a ticket costs than the pool's own quoted price for it, fee excluded:
 * 0 = bought at the quoted chance, 0.5 = paying 50% over it. Comes from the size of the
 * order relative to the pool, not from the 2% fee.
 */
export function ticketPriceImpact(
  t: Pick<Ticket, "costRaw" | "payoffRaw" | "impliedChance">,
): number {
  const fair = (Number(t.payoffRaw) * t.impliedChance) / FEE_NET;
  return fair > 0 ? Math.max(0, Number(t.costRaw) / fair - 1) : 0;
}

export interface LadderPlan {
  tickets: Ticket[];
  /** Largest price impact across tickets (see ticketPriceImpact). */
  maxImpact: number;
  /** Cost-weighted average price impact. */
  avgImpact: number;
  /** Total premium including fees: the most the user can lose on the hedge. */
  maxCostRaw: bigint;
  /** Payout if every ticket wins. */
  maxPayoutRaw: bigint;
  /** Price at which protection starts paying (staircase-centred). */
  attachment: number;
  /** Price beyond which no extra protection is bought. */
  coveredTo: number;
  /** Worst-case gap between the staircase and the ideal straight line, USD. */
  maxStepErrorUsd: number;
  /** Price where hedge payout first equals the premium paid. null if never within the ladder. */
  breakEven: number | null;
  payoffTable: PayoffRow[];
  warnings: string[];
  /** Fraction of the exposure's slope the plan covers (1 = full). */
  coverage: number;
}

export class LadderError extends Error {}

const FEE_NET = 0.98;

/** Tokens needed `target` raw -> smallest USDC input that yields >= target (float model). */
export function costForTokens(
  reserves: Rung["reserves"],
  side: TicketSide,
  targetTokensRaw: number,
): number | null {
  if (targetTokensRaw <= 0) return 0;
  let lo = 0;
  // A token never costs more than 1 USDC, so this bounds the search.
  let hi = Math.ceil((targetTokensRaw / FEE_NET) * 1.02) + 10;
  if (estimateBuyTokens(reserves, side, hi) < targetTokensRaw) return null;
  for (let i = 0; i < 64; i++) {
    const mid = (lo + hi) / 2;
    if (estimateBuyTokens(reserves, side, Math.floor(mid)) >= targetTokensRaw) hi = mid;
    else lo = mid;
    if (hi - lo <= 1) break;
  }
  return Math.ceil(hi);
}

/** Pick consecutive rungs starting at the first one on the protected side of spot. */
export function selectRungs(
  rungs: Rung[],
  protect: Protect,
  spot: number,
  maxRungs: number,
): Rung[] {
  const sorted = [...rungs].sort((a, b) => a.strike - b.strike);
  if (protect === "rise") {
    const start = sorted.findIndex((r) => r.strike >= spot);
    if (start < 0) return [];
    return sorted.slice(start, start + maxRungs);
  }
  // fall: highest rung at/below spot, then walk downward
  let start = -1;
  for (let i = sorted.length - 1; i >= 0; i--) {
    if (sorted[i]!.strike <= spot) {
      start = i;
      break;
    }
  }
  if (start < 0) return [];
  return sorted.slice(Math.max(0, start - maxRungs + 1), start + 1).reverse();
}

/** Width of the price band each rung is responsible for. */
export function rungWidths(strikes: number[]): number[] {
  const n = strikes.length;
  if (n === 1) return [Math.abs(strikes[0]! * 0.02)];
  return strikes.map((k, i) => {
    const prev = strikes[i - 1];
    const next = strikes[i + 1];
    if (prev === undefined) return Math.abs(next! - k);
    if (next === undefined) return Math.abs(k - prev);
    return Math.abs(next - prev) / 2;
  });
}

function planAt(req: LadderRequest, chosen: Rung[], fraction: number) {
  const side: TicketSide = req.protect === "rise" ? "yes" : "no";
  const widths = rungWidths(chosen.map((r) => r.strike));
  const tickets: Ticket[] = [];
  for (let i = 0; i < chosen.length; i++) {
    const r = chosen[i]!;
    const payoffUsd = req.units * widths[i]! * fraction;
    const targetRaw = Math.floor(payoffUsd * 1_000_000);
    if (targetRaw < 1) continue;
    const cost = costForTokens(r.reserves, side, targetRaw);
    if (cost === null)
      throw new LadderError(`Market at strike ${r.strike} is too thin for this size.`);
    const minOut = Math.floor((targetRaw * (10_000 - req.slippageBps)) / 10_000);
    tickets.push({
      marketId: r.marketId,
      strike: r.strike,
      side,
      payoffRaw: BigInt(targetRaw),
      costRaw: BigInt(cost),
      minOutputRaw: BigInt(minOut),
      impliedChance: side === "yes" ? r.yesPrice : 1 - r.yesPrice,
    });
  }
  return tickets;
}

const sumCost = (t: Ticket[]) => t.reduce((a, x) => a + x.costRaw, 0n);

export function solveLadder(req: LadderRequest): LadderPlan {
  if (!(req.units > 0)) throw new LadderError("Nothing to protect: exposure is zero.");
  if (req.maxRungs < 1) throw new LadderError("Need at least one rung.");
  const minChance = req.minChance ?? 0.05;
  const usable = req.rungs.filter(
    (r) => (req.protect === "rise" ? r.yesPrice : 1 - r.yesPrice) >= minChance,
  );
  const chosen = selectRungs(usable, req.protect, req.spot, req.maxRungs);
  if (chosen.length === 0) {
    throw new LadderError(
      req.protect === "rise"
        ? "No live ladder rungs at or above today's price: this ladder has no strikes on the side a price rise needs. Try another expiry or the other direction."
        : "No live ladder rungs at or below today's price: this ladder has no strikes on the side a price fall needs. Try another expiry or the other direction.",
    );
  }

  let fraction: number;
  let tickets: Ticket[];
  if (req.mode.kind === "coverage") {
    fraction = req.mode.fraction;
    if (!(fraction > 0 && fraction <= 1))
      throw new LadderError("Coverage must be between 0 and 100%.");
    tickets = planAt(req, chosen, fraction);
  } else {
    // Largest fraction whose total premium fits the budget (cost is increasing in size).
    const { maxCostRaw } = req.mode;
    if (maxCostRaw <= 0n) throw new LadderError("Budget must be positive.");
    const fits = (f: number) => {
      try {
        return sumCost(planAt(req, chosen, f)) <= maxCostRaw;
      } catch {
        return false;
      }
    };
    if (fits(1)) {
      fraction = 1;
    } else {
      let lo = 0;
      let hi = 1;
      for (let i = 0; i < 40; i++) {
        const mid = (lo + hi) / 2;
        if (fits(mid)) lo = mid;
        else hi = mid;
      }
      fraction = lo;
      if (fraction <= 0) throw new LadderError("Budget is too small to buy any protection.");
    }
    tickets = planAt(req, chosen, fraction);
  }
  if (tickets.length === 0) throw new LadderError("Size is too small to buy any protection.");
  return describePlan(req, chosen, tickets, fraction);
}

/**
 * The largest share of the requested exposure whose tickets all stay within `limit` price
 * impact (see ticketPriceImpact). Returns the full size when it already qualifies, or null when
 * even a tiny order would exceed the limit (the pools are too thin to be useful).
 */
export function sizeForImpactLimit(
  req: LadderRequest,
  limit = IMPACT_LIMIT,
): { fraction: number; plan: LadderPlan } | null {
  const at = (f: number): LadderPlan | null => {
    try {
      return solveLadder({ ...req, mode: { kind: "coverage", fraction: f } });
    } catch {
      return null;
    }
  };
  const full = at(1);
  if (full && full.maxImpact <= limit) return { fraction: 1, plan: full };
  let best: { fraction: number; plan: LadderPlan } | null = null;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    const p = at(mid);
    if (p && p.maxImpact <= limit) {
      lo = mid;
      best = { fraction: mid, plan: p };
    } else {
      hi = mid;
    }
  }
  return best && best.fraction >= 0.02 ? best : null;
}

/** Build the user-facing description of an already-sized set of tickets. */
export function describePlan(
  req: LadderRequest,
  chosen: Rung[],
  tickets: Ticket[],
  coverage: number,
): LadderPlan {
  const strikes = chosen.map((r) => r.strike);
  const widths = rungWidths(strikes);
  const first = strikes[0]!;
  const last = strikes[strikes.length - 1]!;
  const dir = req.protect === "rise" ? 1 : -1;
  const attachment = first - (dir * widths[0]!) / 2;
  const coveredTo = last + (dir * widths[widths.length - 1]!) / 2;
  const maxCostRaw = sumCost(tickets);
  const maxPayoutRaw = tickets.reduce((a, t) => a + t.payoffRaw, 0n);
  const premiumUsd = Number(maxCostRaw) / 1e6;

  const payout = (price: number) => {
    let total = 0n;
    for (const t of tickets) {
      const wins = req.protect === "rise" ? price >= t.strike : price < t.strike;
      if (wins) total += t.payoffRaw;
    }
    return Number(total) / 1e6;
  };

  // Sample prices: from two band-widths before the attachment to two after the far end.
  const w0 = widths[0]!;
  const wn = widths[widths.length - 1]!;
  const lo = Math.min(attachment, coveredTo) - 2 * Math.min(w0, wn);
  const hi = Math.max(attachment, coveredTo) + 2 * Math.min(w0, wn);
  const samples = 13;
  const table: PayoffRow[] = [];
  for (let i = 0; i < samples; i++) {
    const price = lo + ((hi - lo) * i) / (samples - 1);
    const exposureLoss =
      req.protect === "rise" ? req.units * (price - req.spot) : req.units * (req.spot - price);
    const hedge = payout(price);
    table.push({
      price,
      exposureLossUsd: exposureLoss,
      hedgePayoutUsd: hedge,
      netUsd: -exposureLoss + hedge - premiumUsd,
    });
  }

  // Break-even: first price (walking in the protected direction) where payout >= premium.
  let breakEven: number | null = null;
  for (const t of [...tickets].sort((a, b) => dir * (a.strike - b.strike))) {
    if (payout(t.strike + dir * 1e-9) >= premiumUsd) {
      breakEven = t.strike;
      break;
    }
  }

  const maxWidth = Math.max(...widths);
  const warnings: string[] = [
    "The payout rises in steps, not a straight line. Each step is one strike. Between steps you can be over- or under-covered.",
  ];
  if (coverage < 0.999)
    warnings.push(
      `This plan covers about ${(coverage * 100).toFixed(0)}% of your exposure inside the ladder.`,
    );
  warnings.push(
    req.protect === "rise"
      ? `Above ${coveredTo.toLocaleString("en-US", { maximumFractionDigits: 2 })} this hedge stops growing, so further price rises are yours to bear.`
      : `Below ${coveredTo.toLocaleString("en-US", { maximumFractionDigits: 2 })} this hedge stops growing, so further price falls are yours to bear.`,
  );
  warnings.push(
    req.protect === "rise"
      ? `The first ${Math.abs(attachment - req.spot).toLocaleString("en-US", { maximumFractionDigits: 2 })} of a price rise is not covered (your deductible).`
      : `The first ${Math.abs(req.spot - attachment).toLocaleString("en-US", { maximumFractionDigits: 2 })} of a price fall is not covered (your deductible).`,
  );

  const impacts = tickets.map(ticketPriceImpact);
  const maxImpact = Math.max(0, ...impacts);
  const costSum = tickets.reduce((a, t) => a + Number(t.costRaw), 0);
  const avgImpact =
    costSum > 0 ? tickets.reduce((a, t, i) => a + impacts[i]! * Number(t.costRaw), 0) / costSum : 0;
  if (maxImpact > IMPACT_WARN) {
    warnings.push(
      `Your order moves these markets: the worst ticket costs ${(maxImpact * 100).toFixed(0)}% more than the market's own price for it (the average is ${(avgImpact * 100).toFixed(0)}%). That extra cost is real money, and it is the effect of a size that is large for the pool.`,
    );
  }

  return {
    tickets,
    maxImpact,
    avgImpact,
    maxCostRaw,
    maxPayoutRaw,
    attachment,
    coveredTo,
    maxStepErrorUsd: (req.units * maxWidth * coverage) / 2,
    breakEven,
    payoffTable: table,
    warnings,
    coverage,
  };
}
