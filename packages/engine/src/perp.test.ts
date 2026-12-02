import { describe, expect, it } from "vitest";
import type { Candle } from "./data/phoenix";
import { backtestLiquidations, fundingEstimate, perpPosition, type PerpParams } from "./perp";

const base: PerpParams = {
  side: "long",
  units: 10,
  entryPrice: 100,
  leverage: 10,
  maxLeverage: 20,
  maintenanceFactor: 0.5,
  takerFee: 0.00035,
};

describe("perpPosition", () => {
  it("sizes collateral from leverage", () => {
    const p = perpPosition(base);
    expect(p.notionalUsd).toBe(1000);
    expect(p.collateralUsd).toBe(100);
    expect(p.entryFeeUsd).toBeCloseTo(0.35, 10);
  });

  it("long liquidation sits below entry; it is where equity equals maintenance margin", () => {
    const p = perpPosition(base);
    expect(p.liquidationPrice).toBeLessThan(100);
    // check: collateral + pnl == maintenance margin at the liquidation price
    const pnl = 10 * (p.liquidationPrice - 100);
    const maint = (0.5 / 20) * 10 * p.liquidationPrice;
    expect(p.collateralUsd + pnl).toBeCloseTo(maint, 9);
  });

  it("short liquidation sits above entry and satisfies the same identity", () => {
    const p = perpPosition({ ...base, side: "short" });
    expect(p.liquidationPrice).toBeGreaterThan(100);
    const pnl = 10 * (100 - p.liquidationPrice);
    const maint = (0.5 / 20) * 10 * p.liquidationPrice;
    expect(p.collateralUsd + pnl).toBeCloseTo(maint, 9);
  });

  it("higher leverage means a closer liquidation price", () => {
    const a = perpPosition({ ...base, leverage: 5 }).liquidationDistance;
    const b = perpPosition({ ...base, leverage: 10 }).liquidationDistance;
    const c = perpPosition({ ...base, leverage: 20 }).liquidationDistance;
    expect(a).toBeGreaterThan(b);
    expect(b).toBeGreaterThan(c);
  });

  it("at 1x a long is liquidated only after losing nearly everything", () => {
    expect(perpPosition({ ...base, leverage: 1 }).liquidationDistance).toBeGreaterThan(0.97);
  });

  it("rejects impossible leverage", () => {
    expect(() => perpPosition({ ...base, leverage: 25 })).toThrow(RangeError);
    expect(() => perpPosition({ ...base, leverage: 0.5 })).toThrow(RangeError);
  });
});

describe("fundingEstimate", () => {
  const hist = [0.00001, 0.00002, 0.00003, -0.00001].map((r, i) => ({
    timestamp: i,
    ratePerHour: r,
  }));
  it("longs pay positive funding, shorts receive it", () => {
    const long = fundingEstimate(hist, "long", 1000, 10);
    const short = fundingEstimate(hist, "short", 1000, 10);
    const avg = (0.00001 + 0.00002 + 0.00003 - 0.00001) / 4;
    expect(long.avgRatePerHour).toBeCloseTo(avg, 12);
    expect(long.expectedCostUsd).toBeCloseTo(avg * 1000 * 240, 9);
    expect(short.expectedCostUsd).toBeCloseTo(-long.expectedCostUsd, 9);
  });
  it("stress uses the worst hourly rate for your side", () => {
    expect(fundingEstimate(hist, "long", 1000, 1).stressCostUsd).toBeCloseTo(
      0.00003 * 1000 * 24,
      9,
    );
    expect(fundingEstimate(hist, "short", 1000, 1).stressCostUsd).toBeCloseTo(
      -(-0.00001) * 1000 * 24 * -1 * -1,
      9,
    );
  });
  it("needs history", () => {
    expect(() => fundingEstimate([], "long", 1, 1)).toThrow(RangeError);
  });
});

const candle = (i: number, open: number, low: number, high: number): Candle => ({
  time: i * 86_400_000,
  open,
  high,
  low,
  close: open,
  markOpen: open,
  markHigh: high,
  markLow: low,
  markClose: open,
  volume: 1,
});

describe("backtestLiquidations", () => {
  // 10 daily candles; day 5 has a 15% flash drop.
  const candles = Array.from({ length: 10 }, (_, i) =>
    i === 5 ? candle(i, 100, 85, 101) : candle(i, 100, 99, 101),
  );

  it("counts windows that touched the liquidation distance", () => {
    const r = backtestLiquidations(candles, 24, 3, "long", 0.1, 20, 0.5);
    expect(r.windows).toBe(8);
    // windows starting at days 3,4,5 contain day 5
    expect(r.liquidated).toBe(3);
    expect(r.liquidatedFraction).toBeCloseTo(3 / 8, 12);
    expect(r.worstAdverseMove).toBeCloseTo(0.15, 12);
  });

  it("a wide cushion survives the same history", () => {
    const r = backtestLiquidations(candles, 24, 3, "long", 0.2, 20, 0.5);
    expect(r.liquidated).toBe(0);
  });

  it("shorts only care about upward moves", () => {
    const r = backtestLiquidations(candles, 24, 3, "short", 0.05, 20, 0.5);
    expect(r.liquidated).toBe(0);
    expect(r.worstAdverseMove).toBeCloseTo(0.01, 12);
  });

  it("reports the leverage that the worst move would have liquidated", () => {
    const r = backtestLiquidations(candles, 24, 3, "long", 0.1, 20, 0.5);
    const lev = r.worstMoveLiquidatesAbove;
    // Re-derive: a long at that leverage has liquidation distance == worst move.
    const dist = perpPosition({
      side: "long",
      units: 1,
      entryPrice: 100,
      leverage: lev,
      maxLeverage: 20,
      maintenanceFactor: 0.5,
      takerFee: 0,
    }).liquidationDistance;
    expect(dist).toBeCloseTo(0.15, 9);
  });

  it("refuses to pretend with too little history", () => {
    expect(() => backtestLiquidations(candles.slice(0, 2), 24, 3, "long", 0.1, 20, 0.5)).toThrow(
      RangeError,
    );
  });
});
