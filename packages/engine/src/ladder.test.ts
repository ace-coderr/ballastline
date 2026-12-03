import { describe, expect, it } from "vitest";
import { estimateBuyTokens, reservesForPrice } from "./chain/pmamm";
import {
  LadderError,
  costForTokens,
  rungWidths,
  selectRungs,
  sizeForImpactLimit,
  solveLadder,
  type LadderRequest,
  type Rung,
} from "./ladder";

const L_EFF = 400e6; // raw units: a few hundred USDC of liquidity per rung

/** Gold-like ladder: strikes every 20 USD, chance of finishing above falls with strike. */
function goldRungs(): Rung[] {
  const spot = 3640;
  const out: Rung[] = [];
  for (let k = 3560; k <= 3760; k += 20) {
    const p = Math.min(0.9, Math.max(0.1, 0.5 - ((k - spot) / 20) * 0.07));
    out.push({
      strike: k,
      marketId: `m${k}`,
      reserves: reservesForPrice(p, L_EFF),
      yesPrice: p,
    });
  }
  return out;
}

const base = (over: Partial<LadderRequest> = {}): LadderRequest => ({
  units: 16, // about 500 g of gold
  protect: "rise",
  spot: 3640,
  rungs: goldRungs(),
  mode: { kind: "coverage", fraction: 1 },
  maxRungs: 5,
  slippageBps: 100,
  ...over,
});

describe("selectRungs", () => {
  it("rise: starts at the first strike at or above spot", () => {
    const r = selectRungs(goldRungs(), "rise", 3640, 3).map((x) => x.strike);
    expect(r).toEqual([3640, 3660, 3680]);
  });
  it("fall: starts at the highest strike at or below spot and walks down", () => {
    const r = selectRungs(goldRungs(), "fall", 3645, 3).map((x) => x.strike);
    expect(r).toEqual([3640, 3620, 3600]);
  });
  it("returns nothing when no rung is on the protected side", () => {
    expect(selectRungs(goldRungs(), "rise", 9999, 3)).toEqual([]);
    expect(selectRungs(goldRungs(), "fall", 1, 3)).toEqual([]);
  });
});

describe("rungWidths", () => {
  it("uses half the distance to each neighbour", () => {
    expect(rungWidths([100, 110, 130])).toEqual([10, 15, 20]);
  });
});

describe("costForTokens", () => {
  it("returns the smallest input that reaches the target (within 1 raw unit)", () => {
    const res = reservesForPrice(0.4, L_EFF);
    const target = 5_000_000; // 5 tokens
    const cost = costForTokens(res, "yes", target)!;
    expect(estimateBuyTokens(res, "yes", cost)).toBeGreaterThanOrEqual(target);
    expect(estimateBuyTokens(res, "yes", cost - 2)).toBeLessThan(target);
  });
  it("costs at least price/0.98 per token (the 2% fee is included)", () => {
    const res = reservesForPrice(0.4, L_EFF);
    const target = 1_000_000;
    const cost = costForTokens(res, "yes", target)!;
    expect(cost / target).toBeGreaterThanOrEqual(0.4 / 0.98 - 1e-6);
  });
  it("in a very thin market the price climbs to about 1 USDC per token (no discount left)", () => {
    const target = 1e9;
    const cost = costForTokens(reservesForPrice(0.5, 1_000), "yes", target)!;
    expect(cost / target).toBeGreaterThan(0.99);
  });
});

describe("solveLadder (protect against a rise)", () => {
  const plan = solveLadder(base());

  it("buys YES on consecutive strikes with payoff = units x band width", () => {
    expect(plan.tickets.map((t) => t.strike)).toEqual([3640, 3660, 3680, 3700, 3720]);
    expect(plan.tickets.every((t) => t.side === "yes")).toBe(true);
    // Interior rung: width 20 => 16 units * 20 USD = 320 USD of payoff.
    const mid = plan.tickets[2]!;
    expect(Number(mid.payoffRaw) / 1e6).toBeCloseTo(320, 3);
  });

  it("max cost is the sum of what is spent, and is less than the max payout", () => {
    const sum = plan.tickets.reduce((a, t) => a + t.costRaw, 0n);
    expect(plan.maxCostRaw).toBe(sum);
    expect(plan.maxCostRaw < plan.maxPayoutRaw).toBe(true);
  });

  it("every ticket costs at least chance/0.98 of its payoff", () => {
    for (const t of plan.tickets) {
      const lower = (Number(t.payoffRaw) * t.impliedChance) / 0.98;
      expect(Number(t.costRaw)).toBeGreaterThanOrEqual(lower * 0.999);
    }
  });

  it("minimum output allows exactly the stated slippage", () => {
    for (const t of plan.tickets) {
      expect(Number(t.minOutputRaw)).toBeCloseTo(Number(t.payoffRaw) * 0.99, -1);
      expect(t.minOutputRaw <= t.payoffRaw).toBe(true);
    }
  });

  it("payoff table never pays negative and only grows as price rises", () => {
    const pays = plan.payoffTable.map((r) => r.hedgePayoutUsd);
    expect(pays.every((p) => p >= 0)).toBe(true);
    for (let i = 1; i < pays.length; i++) expect(pays[i]!).toBeGreaterThanOrEqual(pays[i - 1]!);
  });

  it("the staircase tracks the ideal line within the stated step error", () => {
    for (const row of plan.payoffTable) {
      if (row.price < plan.attachment || row.price > plan.coveredTo) continue;
      const ideal = 16 * (row.price - plan.attachment);
      expect(Math.abs(row.hedgePayoutUsd - ideal)).toBeLessThanOrEqual(plan.maxStepErrorUsd + 1e-6);
    }
  });

  it("worst case after hedging is exactly the premium paid (no liquidation)", () => {
    const premium = Number(plan.maxCostRaw) / 1e6;
    const flat = plan.payoffTable.find((r) => r.hedgePayoutUsd === 0 && r.exposureLossUsd <= 0)!;
    // Price fell or stayed: no payout, you lose only the premium on the hedge,
    // and you gain on the exposure itself.
    expect(flat.netUsd).toBeCloseTo(-flat.exposureLossUsd - premium, 6);
  });

  it("reports a break-even strike inside the ladder and warns about the steps", () => {
    expect(plan.breakEven).not.toBeNull();
    expect(plan.warnings.join(" ")).toMatch(/steps/);
    expect(plan.warnings.join(" ")).toMatch(/deductible/);
  });
});

describe("price impact and order sizing", () => {
  const thinRungs = (): Rung[] =>
    goldRungs().map((r) => ({ ...r, reserves: reservesForPrice(r.yesPrice, 60e6) }));

  it("a deep pool has small impact; a thin pool has large impact", () => {
    const deep = solveLadder(base());
    const thin = solveLadder(base({ rungs: thinRungs() }));
    expect(deep.maxImpact).toBeLessThan(thin.maxImpact);
    expect(thin.maxImpact).toBeGreaterThan(0.3);
  });

  it("impact excludes the 2% fee: a tiny order in a deep pool is near zero", () => {
    const tiny = solveLadder(base({ units: 0.01 }));
    expect(tiny.maxImpact).toBeLessThan(0.02);
  });

  it("warns in plain words when impact is high", () => {
    const thin = solveLadder(base({ rungs: thinRungs() }));
    expect(thin.warnings.join(" ")).toMatch(/moves these markets/);
  });

  it("finds a smaller size that stays under the limit", () => {
    const r = sizeForImpactLimit(base({ rungs: thinRungs() }), 0.15);
    expect(r).not.toBeNull();
    expect(r!.fraction).toBeLessThan(1);
    expect(r!.plan.maxImpact).toBeLessThanOrEqual(0.15 + 1e-9);
    // and it is close to the largest such size: 10% more would break the limit
    const bigger = solveLadder(
      base({
        rungs: thinRungs(),
        mode: { kind: "coverage", fraction: Math.min(1, r!.fraction * 1.1) },
      }),
    );
    expect(bigger.maxImpact).toBeGreaterThan(0.15);
  });

  it("keeps full size when it already qualifies", () => {
    const r = sizeForImpactLimit(base({ units: 0.01 }), 0.15);
    expect(r?.fraction).toBe(1);
  });

  it("gives up honestly when the pools cannot take any useful order", () => {
    const dry = goldRungs().map((r) => ({ ...r, reserves: reservesForPrice(r.yesPrice, 1_000) }));
    expect(sizeForImpactLimit(base({ rungs: dry }), 0.15)).toBeNull();
  });
});

describe("solveLadder (thin rungs)", () => {
  it("skips rungs whose ticket has under 5% chance of paying", () => {
    const rungs = goldRungs().map((r) =>
      r.strike >= 3720 ? { ...r, yesPrice: 0.04, reserves: reservesForPrice(0.04, L_EFF) } : r,
    );
    const plan = solveLadder(base({ rungs, maxRungs: 7 }));
    expect(plan.tickets.every((t) => t.strike < 3720)).toBe(true);
  });
  it("lets the caller lower the threshold", () => {
    const rungs = goldRungs().map((r) =>
      r.strike >= 3720 ? { ...r, yesPrice: 0.04, reserves: reservesForPrice(0.04, L_EFF) } : r,
    );
    const plan = solveLadder(base({ rungs, maxRungs: 7, minChance: 0.01 }));
    expect(plan.tickets.some((t) => t.strike >= 3720)).toBe(true);
  });
});

describe("solveLadder (protect against a fall)", () => {
  it("buys NO on descending strikes", () => {
    const plan = solveLadder(base({ protect: "fall", spot: 3645 }));
    expect(plan.tickets.map((t) => t.strike)).toEqual([3640, 3620, 3600, 3580, 3560]);
    expect(plan.tickets.every((t) => t.side === "no")).toBe(true);
    const pays = [...plan.payoffTable].reverse().map((r) => r.hedgePayoutUsd);
    for (let i = 1; i < pays.length; i++) expect(pays[i]!).toBeGreaterThanOrEqual(pays[i - 1]!);
  });
});

describe("solveLadder (budget mode)", () => {
  it("never exceeds the budget and uses most of it", () => {
    const full = solveLadder(base());
    const budget = full.maxCostRaw / 2n;
    const plan = solveLadder(base({ mode: { kind: "budget", maxCostRaw: budget } }));
    expect(plan.maxCostRaw <= budget).toBe(true);
    expect(Number(plan.maxCostRaw)).toBeGreaterThan(Number(budget) * 0.97);
    expect(plan.coverage).toBeLessThan(1);
    expect(plan.coverage).toBeGreaterThan(0.3);
    expect(plan.warnings.join(" ")).toMatch(/covers about/);
  });

  it("buys full cover when the budget is generous", () => {
    const full = solveLadder(base());
    const plan = solveLadder(base({ mode: { kind: "budget", maxCostRaw: full.maxCostRaw * 3n } }));
    expect(plan.coverage).toBe(1);
    expect(plan.maxCostRaw).toBe(full.maxCostRaw);
  });

  it("explains a budget that is too small", () => {
    expect(() => solveLadder(base({ mode: { kind: "budget", maxCostRaw: 1n } }))).toThrow(
      LadderError,
    );
  });
});

describe("solveLadder (errors)", () => {
  it("rejects empty exposure and missing rungs with plain messages", () => {
    expect(() => solveLadder(base({ units: 0 }))).toThrow(/zero/);
    expect(() => solveLadder(base({ spot: 99999 }))).toThrow(/No live ladder rungs/);
    expect(() => solveLadder(base({ mode: { kind: "coverage", fraction: 1.5 } }))).toThrow(
      LadderError,
    );
  });
});
