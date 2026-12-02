/**
 * "Why not just a perp?" The same hedge as a Phoenix perpetual: where it
 * would be liquidated, what funding it would cost, and how often history
 * would have liquidated it. All inputs are real Phoenix data passed in with
 * their provenance; nothing is assumed.
 *
 * Liquidation model (from Phoenix's published margin docs):
 *   initial margin  = notional / maxLeverage
 *   maintenance     = maintenanceFactor * initial margin   (factor = 50% on these markets)
 *   liquidatable when collateral + unrealised PnL + funding < maintenance margin
 * This is an estimate for one isolated position; Phoenix's live account health
 * (fees, cross-collateral, tier changes) can differ.
 */
import type { Candle, FundingPoint } from "./data/phoenix";

export type PerpSide = "long" | "short";

export interface PerpParams {
  side: PerpSide;
  /** Position size in underlying units (same units as the hedge). */
  units: number;
  entryPrice: number;
  /** Leverage the user would choose (<= maxLeverage). */
  leverage: number;
  /** Phoenix max leverage for this market/size tier. */
  maxLeverage: number;
  /** Maintenance factor as a fraction of initial margin (Phoenix: 0.5). */
  maintenanceFactor: number;
  /** Taker fee as a fraction of notional (Phoenix: 0.00035). */
  takerFee: number;
}

export interface PerpPosition {
  notionalUsd: number;
  collateralUsd: number;
  liquidationPrice: number;
  /** How far price must move against you to be liquidated, as a fraction of entry. */
  liquidationDistance: number;
  entryFeeUsd: number;
}

export function perpPosition(p: PerpParams): PerpPosition {
  if (!(p.leverage >= 1 && p.leverage <= p.maxLeverage)) {
    throw new RangeError(`Leverage must be between 1 and ${p.maxLeverage}`);
  }
  if (!(p.units > 0 && p.entryPrice > 0)) throw new RangeError("Size and price must be positive");
  const notional = p.units * p.entryPrice;
  const collateral = notional / p.leverage;
  const m = p.maintenanceFactor / p.maxLeverage; // maintenance margin / notional
  const liq =
    p.side === "long"
      ? (p.entryPrice * (1 - 1 / p.leverage)) / (1 - m)
      : (p.entryPrice * (1 + 1 / p.leverage)) / (1 + m);
  return {
    notionalUsd: notional,
    collateralUsd: collateral,
    liquidationPrice: liq,
    liquidationDistance: Math.abs(p.entryPrice - liq) / p.entryPrice,
    entryFeeUsd: notional * p.takerFee,
  };
}

export interface FundingEstimate {
  /** Average hourly rate over the sample (fraction of notional; positive = longs pay). */
  avgRatePerHour: number;
  hoursInSample: number;
  horizonHours: number;
  /** Expected funding over the horizon in USD; positive = you pay. */
  expectedCostUsd: number;
  /** Same using the single worst hourly rate seen (for your side), as a stress figure. */
  stressCostUsd: number;
}

export function fundingEstimate(
  history: FundingPoint[],
  side: PerpSide,
  notionalUsd: number,
  horizonDays: number,
): FundingEstimate {
  if (history.length === 0) throw new RangeError("No funding history");
  const sign = side === "long" ? 1 : -1;
  const avg = history.reduce((s, p) => s + p.ratePerHour, 0) / history.length;
  const horizonHours = horizonDays * 24;
  const worst =
    sign === 1
      ? Math.max(...history.map((p) => p.ratePerHour))
      : Math.min(...history.map((p) => p.ratePerHour));
  return {
    avgRatePerHour: avg,
    hoursInSample: history.length,
    horizonHours,
    expectedCostUsd: sign * avg * notionalUsd * horizonHours,
    stressCostUsd: sign * worst * notionalUsd * horizonHours,
  };
}

export interface BacktestResult {
  windows: number;
  /** Windows in which price touched the liquidation level. */
  liquidated: number;
  liquidatedFraction: number;
  /** Largest adverse move from a window's start to its worst point, fraction of start price. */
  worstAdverseMove: number;
  /** Leverage at which the worst historical window would just have liquidated. */
  worstMoveLiquidatesAbove: number;
  firstCandle: string;
  lastCandle: string;
  candleCount: number;
  horizonDays: number;
}

/**
 * Slide a window of `horizonDays` over real candles. For each start, enter at the
 * candle's open (mark) and check whether any later mark low/high in the window
 * crossed the liquidation distance for this leverage.
 */
export function backtestLiquidations(
  candles: Candle[],
  candleHours: number,
  horizonDays: number,
  side: PerpSide,
  liquidationDistance: number,
  maxLeverage: number,
  maintenanceFactor: number,
): BacktestResult {
  const span = Math.round((horizonDays * 24) / candleHours);
  if (span < 1) throw new RangeError("Horizon shorter than one candle");
  if (candles.length <= span) throw new RangeError("Not enough history for this horizon");
  let liquidated = 0;
  let windows = 0;
  let worst = 0;
  for (let i = 0; i + span <= candles.length; i++) {
    const entry = candles[i]!.markOpen;
    let adverse = 0;
    for (let j = i; j < i + span; j++) {
      const c = candles[j]!;
      const move = side === "long" ? (entry - c.markLow) / entry : (c.markHigh - entry) / entry;
      if (move > adverse) adverse = move;
    }
    windows++;
    if (adverse >= liquidationDistance) liquidated++;
    if (adverse > worst) worst = adverse;
  }
  // For leverage L: distance ~ (1 - 1/L)/(1-m) for long => solve for L at the worst adverse move.
  const m = maintenanceFactor / maxLeverage;
  const longL = worst >= 1 ? Infinity : 1 / (1 - (1 - worst) * (1 - m));
  const shortL = 1 / ((1 + worst) * (1 + m) - 1);
  const first = candles[0]!;
  const last = candles[candles.length - 1]!;
  return {
    windows,
    liquidated,
    liquidatedFraction: windows === 0 ? 0 : liquidated / windows,
    worstAdverseMove: worst,
    worstMoveLiquidatesAbove: side === "long" ? longL : shortL,
    firstCandle: new Date(first.time).toISOString(),
    lastCandle: new Date(last.time).toISOString(),
    candleCount: candles.length,
    horizonDays,
  };
}
