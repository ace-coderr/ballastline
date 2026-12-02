/**
 * Phoenix public API (keyless, read-only, mainnet). Verified 2026-12-02.
 * Docs: https://docs.phoenix.trade/llms.txt
 */
import { arr, getJson, num, rec, type Fetcher, type Sourced } from "./sourced";

export const PHOENIX_API = "https://perp-api.phoenix.trade";

/** Phoenix market symbols for the underlyings Ballastline supports. */
export const PHOENIX_SYMBOL = {
  SOL: "SOL",
  GOLD: "GOLD",
  WTI: "WTIOIL",
  COPPER: "COPPER",
} as const;
export type Underlying = keyof typeof PHOENIX_SYMBOL;

export interface Candle {
  /** Candle open time, ms since epoch. */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  markOpen: number;
  markHigh: number;
  markLow: number;
  markClose: number;
  volume: number;
}

export interface FundingPoint {
  /** Seconds since epoch (start of the hour). */
  timestamp: number;
  /** Hourly funding as a FRACTION of notional (0.00001731 = 0.001731%). */
  ratePerHour: number;
}

export interface OrderbookLevel {
  price: number;
  size: number;
}

export interface MarketInfo {
  symbol: string;
  baseLotsDecimals: number;
  tickSize: number;
  maxLeverage: number;
  /** Maintenance risk factor as published (percent of initial margin). */
  maintenancePercent: number;
  takerFee: number;
  isolatedOnly: boolean;
  fundingIntervalSeconds: number;
  assetClass: string;
  /**
   * True when the underlying market is trading now. Commodity perps follow the
   * CME calendar and close on weekends; ladders must not expire while closed.
   */
  tradingOpen: boolean;
  /** ISO time of the next open/close transition for commodity markets, if published. */
  nextTransitionUtc: string | null;
}

export class PhoenixClient {
  constructor(
    private readonly fetcher: Fetcher = (u, i) => fetch(u, i),
    private readonly base = PHOENIX_API,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private stamp<T>(value: T, source: string, url: string, asOf?: string): Sourced<T> {
    return {
      value,
      source,
      url,
      fetchedAt: this.now().toISOString(),
      ...(asOf ? { asOf } : {}),
    };
  }

  async markPrice(symbol: string): Promise<Sourced<number>> {
    const url = `${this.base}/v1/market/${symbol}/mark-price`;
    const j = rec(await getJson(this.fetcher, url), "mark-price", url);
    const mp = rec(j.markPrice, "markPrice", url);
    const price = num(mp.price, "markPrice.price", url);
    if (price <= 0) throw new Error(`Phoenix returned a non-positive mark for ${symbol}`);
    return this.stamp(price, `Phoenix mark price (${symbol})`, url);
  }

  /** Latest stats: mark, oracle (index) price, 24h reference, funding. */
  async latestStats(symbol: string) {
    const url = `${this.base}/v1/market/${symbol}/stats/latest`;
    const j = rec(await getJson(this.fetcher, url), "stats/latest", url);
    const ts = num(j.timestamp_ms, "timestamp_ms", url);
    return {
      mark: this.stamp(
        num(j.mark_price, "mark_price", url),
        `Phoenix mark price (${symbol})`,
        url,
        new Date(ts).toISOString(),
      ),
      oracle: this.stamp(
        num(j.oracle_price, "oracle_price", url),
        `Phoenix index price (${symbol})`,
        url,
        new Date(ts).toISOString(),
      ),
      currentFundingRate: num(j.current_funding_rate, "current_funding_rate", url),
    };
  }

  async candles(symbol: string, timeframe: string, limit: number): Promise<Sourced<Candle[]>> {
    const url = `${this.base}/v1/candles/${symbol}?timeframe=${encodeURIComponent(timeframe)}&limit=${limit}`;
    const rows = arr(await getJson(this.fetcher, url), "candles", url);
    const candles = rows.map((r): Candle => {
      const c = rec(r, "candle", url);
      return {
        time: num(c.time, "time", url),
        open: num(c.open, "open", url),
        high: num(c.high, "high", url),
        low: num(c.low, "low", url),
        close: num(c.close, "close", url),
        markOpen: num(c.markOpen, "markOpen", url),
        markHigh: num(c.markHigh, "markHigh", url),
        markLow: num(c.markLow, "markLow", url),
        markClose: num(c.markClose, "markClose", url),
        volume: num(c.volume, "volume", url),
      };
    });
    const last = candles[candles.length - 1];
    return this.stamp(
      candles,
      `Phoenix ${timeframe} candles (${symbol})`,
      url,
      last ? new Date(last.time).toISOString() : undefined,
    );
  }

  async fundingHistory(symbol: string): Promise<Sourced<FundingPoint[]>> {
    const url = `${this.base}/v1/funding/${symbol}/rates`;
    const j = rec(await getJson(this.fetcher, url), "funding", url);
    const points = arr(j.rates, "rates", url).map((r): FundingPoint => {
      const p = rec(r, "rate", url);
      return {
        timestamp: num(p.timestamp, "timestamp", url),
        // API gives percent per hour; convert to a fraction.
        ratePerHour: num(p.fundingRatePercentage, "fundingRatePercentage", url) / 100,
      };
    });
    return this.stamp(points, `Phoenix funding rate history (${symbol})`, url);
  }

  async orderbook(
    symbol: string,
  ): Promise<Sourced<{ bids: OrderbookLevel[]; asks: OrderbookLevel[] }>> {
    const url = `${this.base}/v1/view/orderbook/${symbol}`;
    const j = rec(await getJson(this.fetcher, url), "orderbook", url);
    const side = (v: unknown, label: string): OrderbookLevel[] =>
      arr(v, label, url).map((l) => {
        const [price, size] = arr(l, "level", url);
        return { price: num(price, "price", url), size: num(size, "size", url) };
      });
    return this.stamp(
      { bids: side(j.bids, "bids"), asks: side(j.asks, "asks") },
      `Phoenix order book (${symbol})`,
      url,
    );
  }

  async market(symbol: string): Promise<Sourced<MarketInfo>> {
    const url = `${this.base}/exchange/markets`;
    const list = arr(await getJson(this.fetcher, url), "markets", url);
    for (const m of list) {
      const o = rec(m, "market", url);
      if (o.symbol !== symbol) continue;
      const tiers = arr(o.leverageTiers, "leverageTiers", url);
      const risk = rec(o.riskFactors, "riskFactors", url);
      const meta = rec(o.metadata, "metadata", url);
      const top = rec(tiers[0], "tier", url);
      const commodity =
        typeof o.commodityMetadata === "object" && o.commodityMetadata !== null
          ? (o.commodityMetadata as Record<string, unknown>)
          : null;
      const calendar =
        typeof meta.calendar === "object" && meta.calendar !== null
          ? (meta.calendar as Record<string, unknown>)
          : null;
      return this.stamp(
        {
          symbol,
          baseLotsDecimals: num(o.baseLotsDecimals, "baseLotsDecimals", url),
          tickSize: num(o.tickSize, "tickSize", url),
          maxLeverage: num(top.maxLeverage, "maxLeverage", url),
          maintenancePercent: num(risk.maintenance, "maintenance", url),
          takerFee: num(o.takerFee, "takerFee", url),
          isolatedOnly: o.isolatedOnly === true,
          fundingIntervalSeconds: num(o.fundingIntervalSeconds, "fundingIntervalSeconds", url),
          assetClass: typeof meta.assetClass === "string" ? meta.assetClass : "unknown",
          tradingOpen:
            o.marketStatus === "active" &&
            (commodity === null ||
              (commodity.status === "active" && commodity.isAfterHours !== true)),
          nextTransitionUtc:
            calendar && typeof calendar.nextMarketTransitionUtc === "string"
              ? calendar.nextMarketTransitionUtc
              : null,
        },
        `Phoenix market parameters (${symbol})`,
        url,
      );
    }
    throw new Error(`Phoenix has no market "${symbol}"`);
  }
}
