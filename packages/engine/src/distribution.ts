/**
 * Market-implied price distribution from a strike ladder.
 * Each rung quotes P(price >= K). Differences between neighbouring rungs give
 * the probability of landing between two strikes.
 */

export interface RungQuote {
  strike: number;
  /** Probability that price at expiry is >= strike (the YES price). */
  probAbove: number;
}

export interface Bin {
  /** Lower bound (null = open-ended below). */
  from: number | null;
  /** Upper bound (null = open-ended above). */
  to: number | null;
  probability: number;
}

export interface ImpliedDistribution {
  bins: Bin[];
  /** Number of rungs whose price had to be adjusted to keep probabilities ordered. */
  adjustedRungs: number;
  /** Median read off the ladder, linearly interpolated; null if outside the ladder. */
  median: number | null;
  /** Probability-weighted mean of the bins inside the ladder (tails excluded). */
  meanInsideLadder: number | null;
  /** Total probability the ladder places inside its own range. */
  massInsideLadder: number;
}

/** Pool-adjacent-violators: closest non-increasing sequence to the input. */
export function nonIncreasing(values: number[]): { fitted: number[]; adjusted: number } {
  const blocks: { sum: number; n: number }[] = [];
  for (const v of values) {
    blocks.push({ sum: v, n: 1 });
    while (blocks.length > 1) {
      const b = blocks[blocks.length - 1]!;
      const a = blocks[blocks.length - 2]!;
      if (a.sum / a.n >= b.sum / b.n) break;
      blocks.splice(blocks.length - 2, 2, { sum: a.sum + b.sum, n: a.n + b.n });
    }
  }
  const fitted: number[] = [];
  for (const b of blocks) for (let i = 0; i < b.n; i++) fitted.push(b.sum / b.n);
  const adjusted = fitted.filter((f, i) => Math.abs(f - values[i]!) > 1e-12).length;
  return { fitted, adjusted };
}

export function impliedDistribution(quotes: RungQuote[]): ImpliedDistribution {
  if (quotes.length < 2) throw new RangeError("Need at least two rungs for a distribution");
  const sorted = [...quotes].sort((a, b) => a.strike - b.strike);
  const clamp = (p: number) => Math.min(1, Math.max(0, p));
  const { fitted, adjusted } = nonIncreasing(sorted.map((q) => clamp(q.probAbove)));

  const bins: Bin[] = [];
  bins.push({ from: null, to: sorted[0]!.strike, probability: 1 - fitted[0]! });
  for (let i = 0; i < sorted.length - 1; i++) {
    bins.push({
      from: sorted[i]!.strike,
      to: sorted[i + 1]!.strike,
      probability: fitted[i]! - fitted[i + 1]!,
    });
  }
  bins.push({
    from: sorted[sorted.length - 1]!.strike,
    to: null,
    probability: fitted[fitted.length - 1]!,
  });

  // Median: the strike where P(price >= K) crosses 0.5, interpolated.
  let median: number | null = null;
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = fitted[i]!;
    const b = fitted[i + 1]!;
    if (a >= 0.5 && b <= 0.5) {
      const t = a === b ? 0 : (a - 0.5) / (a - b);
      median = sorted[i]!.strike + t * (sorted[i + 1]!.strike - sorted[i]!.strike);
      break;
    }
  }

  const inside = bins.filter((b) => b.from !== null && b.to !== null);
  const mass = inside.reduce((s, b) => s + b.probability, 0);
  const mean =
    mass > 0
      ? inside.reduce((s, b) => s + b.probability * ((b.from! + b.to!) / 2), 0) / mass
      : null;

  return { bins, adjustedRungs: adjusted, median, meanInsideLadder: mean, massInsideLadder: mass };
}
