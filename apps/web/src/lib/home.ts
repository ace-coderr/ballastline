/**
 * Real figures for the home page. Every one is read live from chain or from Phoenix, and keeps
 * its source and time so the page can show them on hover. Nothing here is a made-up statistic.
 */
import { phoenix } from "./phoenix";
import type { Connection } from "@solana/web3.js";
import {
  backtestLiquidations,
  fetchSettlementSlots,
  fundingEstimate,
  loadLadders,
  perpPosition,
  type Candle,
  type Sourced,
} from "@ballastline/engine";

export interface Mark {
  symbol: "GOLD" | "WTIOIL" | "SOL" | "COPPER";
  label: string;
  price: number;
  source: string;
  fetchedAt: string;
}

const MARKS: { symbol: Mark["symbol"]; label: string }[] = [
  { symbol: "GOLD", label: "Gold" },
  { symbol: "WTIOIL", label: "WTI" },
  { symbol: "SOL", label: "SOL" },
  { symbol: "COPPER", label: "Copper" },
];

export async function loadMarks(): Promise<Mark[]> {
  const ph = phoenix();
  const out = await Promise.allSettled(MARKS.map((m) => ph.markPrice(m.symbol)));
  const marks: Mark[] = [];
  out.forEach((r, i) => {
    if (r.status === "fulfilled") {
      marks.push({
        ...MARKS[i]!,
        price: r.value.value,
        source: r.value.source,
        fetchedAt: r.value.fetchedAt,
      });
    }
  });
  if (marks.length === 0) throw new Error("Phoenix did not answer");
  return marks;
}

export interface ChainStats {
  liveLadders: number;
  markets: number;
  settled: number;
  /** YES and NO tokens outstanding across all markets, at $1 face value each. */
  issuedFaceUsd: number;
  finalized: number;
  escalated: number;
  /** The latest settlement with its two source prices, if any. */
  latest: null | {
    outcome: "yes" | "no";
    priceA: number;
    priceB: number;
    fresh: boolean;
    status: string;
    asset: string;
    strike: number;
    proposedAt: number;
  };
  readAt: string;
}

export async function loadChainStats(conn: Connection): Promise<ChainStats> {
  const now = Math.floor(Date.now() / 1000);
  const groups = await loadLadders(conn, { recentSecs: 60 * 86_400 });
  const markets = groups.flatMap((g) => g.markets);
  const live = groups.filter(
    (g) => g.expiryTs > now + 90 && g.markets.filter((m) => m.funded).length >= 2,
  );

  // Token supply of every YES and NO mint, two reads per 100 markets.
  const mints = markets.flatMap((m) => [m.state.yesMint, m.state.noMint]);
  let supply = 0n;
  for (let i = 0; i < mints.length; i += 100) {
    const infos = await conn.getMultipleAccountsInfo(mints.slice(i, i + 100));
    for (const info of infos) {
      if (info && info.data.length >= 44) supply += Buffer.from(info.data).readBigUInt64LE(36);
    }
  }

  const slots = await fetchSettlementSlots(
    conn,
    markets.map((m) => m.rules.pmMarket),
  );
  let finalized = 0;
  let escalated = 0;
  let latest: ChainStats["latest"] = null;
  slots.forEach((s, i) => {
    const st = s.settlement;
    if (!st) return;
    if (st.status === "finalized") finalized++;
    if (st.status === "escalated") escalated++;
    const m = markets[i]!;
    if (st.status === "finalized" && (!latest || st.proposedAt > latest.proposedAt)) {
      latest = {
        outcome: st.outcome,
        priceA: Number(st.priceAE6) / 1e6,
        priceB: Number(st.priceBE6) / 1e6,
        fresh: st.sourcesFresh,
        status: st.status,
        asset: m.rules.underlying,
        strike: Number(m.rules.strikeE6) / 1e6,
        proposedAt: st.proposedAt,
      };
    }
  });

  return {
    liveLadders: live.length,
    markets: markets.length,
    settled: markets.filter((m) => m.state.resolved).length,
    issuedFaceUsd: Number(supply) / 1e6,
    finalized,
    escalated,
    latest,
    readAt: new Date().toISOString(),
  };
}

export interface PerpSample {
  symbol: string;
  leverage: number;
  horizonDays: number;
  liquidationDistance: number;
  liquidatedFraction: number;
  windows: number;
  firstCandle: string;
  fundingStressUsdPer1000: number;
  maxLeverage: number;
  sources: { market: Sourced<unknown>; candles: Sourced<unknown>; funding: Sourced<unknown> };
}

/** What a 5x SOL perp would really have gone through, from Phoenix's own candles and funding. */
export async function loadPerpSample(): Promise<PerpSample> {
  const ph = phoenix();
  const [market, mark, candles, funding] = await Promise.all([
    ph.market("SOL"),
    ph.markPrice("SOL"),
    ph.candles("SOL", "4h", 2500),
    ph.fundingHistory("SOL"),
  ]);
  const m = market.value;
  const leverage = Math.min(5, m.maxLeverage);
  const horizonDays = 14;
  const pos = perpPosition({
    side: "long",
    units: 1000 / mark.value,
    entryPrice: mark.value,
    leverage,
    maxLeverage: m.maxLeverage,
    maintenanceFactor: m.maintenancePercent / 100,
    takerFee: m.takerFee,
  });
  const back = backtestLiquidations(
    candles.value,
    4,
    horizonDays,
    "long",
    pos.liquidationDistance,
    m.maxLeverage,
    m.maintenancePercent / 100,
  );
  const f = fundingEstimate(funding.value, "long", 1000, horizonDays);
  return {
    symbol: "SOL",
    leverage,
    horizonDays,
    liquidationDistance: pos.liquidationDistance,
    liquidatedFraction: back.liquidatedFraction,
    windows: back.windows,
    firstCandle: back.firstCandle,
    fundingStressUsdPer1000: f.stressCostUsd,
    maxLeverage: m.maxLeverage,
    sources: { market, candles, funding },
  };
}

export async function loadCloses(symbol: string): Promise<Sourced<Candle[]>> {
  return phoenix().candles(symbol, "1d", 120);
}
