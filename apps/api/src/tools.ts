/**
 * What the agent API can do. Every function takes validated input and returns plain JSON.
 * Prices, ladders and quotes come from the same engine the web app uses, so an agent sees
 * exactly what a person sees; every figure that comes from outside carries its source.
 */
import { PublicKey, type Connection } from "@solana/web3.js";
import {
  ASSETS,
  backtestLiquidations,
  buildPurchaseTransactions,
  fetchSettlementSlots,
  fundingEstimate,
  HedgeError,
  impliedDistribution,
  loadLadders,
  loadPositions,
  perpPosition,
  PhoenixClient,
  planHedge,
  poolValueUsd,
  profileExposure,
  UNDERLYING_LABEL,
  type Asset,
  type Direction,
  type HedgePlan,
  type LadderGroup,
} from "@ballastline/engine";

/** Public wallet used only to simulate quotes; it never signs anything. */
const QUOTER = new PublicKey("7rCkU1PMPBqVppenFBChYyxBd7JDZciPqZyQtvhNskwY");

export class ToolError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

const usd = (raw: bigint) => Number(raw) / 1e6;
const iso = (ts: number) => new Date(ts * 1000).toISOString();

// Ladder reads are the expensive part (a program scan), so share one read for a few seconds.
let cache: { at: number; groups: Promise<LadderGroup[]> } | undefined;
function ladders(conn: Connection, recentSecs = 0): Promise<LadderGroup[]> {
  if (recentSecs === 0 && cache && Date.now() - cache.at < 15_000) return cache.groups;
  const groups = loadLadders(conn, { recentSecs });
  if (recentSecs === 0) cache = { at: Date.now(), groups };
  groups.catch(() => {
    if (cache?.groups === groups) cache = undefined;
  });
  return groups;
}

const isLive = (g: LadderGroup, now = Math.floor(Date.now() / 1000)) =>
  g.expiryTs > now + 90 && g.markets.filter((m) => m.funded).length >= 2;

function pickGroup(all: LadderGroup[], asset: Asset, key?: string): LadderGroup {
  const live = all.filter((g) => g.underlying === asset && isLive(g));
  if (key) {
    const g = live.find((x) => x.key === key);
    if (!g) throw new ToolError(`No live ladder with key ${key} for ${asset}.`, "ladder_not_found");
    return g;
  }
  const g = [...live].sort((a, b) => a.expiryTs - b.expiryTs)[0];
  if (!g)
    throw new ToolError(
      `There is no live ${asset} ladder right now. Ladders are created on a schedule and expire; call list_ladders to see what is open.`,
      "no_live_ladder",
    );
  return g;
}

export interface ExposureArgs {
  asset: Asset;
  quantity: number;
  unit: string;
  direction: Direction;
  horizon_days?: number | undefined;
  hedge_ratio?: number | undefined;
}

function exposureOf(a: ExposureArgs, spot: number) {
  try {
    return profileExposure(
      {
        asset: a.asset,
        quantity: a.quantity,
        unit: a.unit,
        direction: a.direction,
        horizonDays: a.horizon_days ?? 30,
        ...(a.hedge_ratio !== undefined ? { hedgeRatio: a.hedge_ratio } : {}),
      },
      spot,
    );
  } catch (e) {
    throw new ToolError(e instanceof Error ? e.message : String(e), "bad_exposure");
  }
}

export async function profileExposureTool(_conn: Connection, a: ExposureArgs) {
  const ph = new PhoenixClient();
  const sym = ASSETS[a.asset].phoenixSymbol;
  const [mark, candles] = await Promise.all([ph.markPrice(sym), ph.candles(sym, "1d", 365)]);
  const exposure = exposureOf(a, mark.value);
  const closes = candles.value.map((c) => c.markClose);
  const rets = closes.slice(1).map((c, i) => Math.log(c / closes[i]!));
  const mean = rets.reduce((s, r) => s + r, 0) / rets.length;
  const sd = Math.sqrt(rets.reduce((s, r) => s + (r - mean) ** 2, 0) / (rets.length - 1));
  const days = a.horizon_days ?? 30;
  const typical = sd * Math.sqrt(days);
  return {
    exposure: {
      asset: exposure.asset,
      direction: exposure.direction,
      horizonDays: exposure.horizonDays,
      yourQuantity: exposure.userQuantity,
      yourUnit: exposure.userUnit,
      marketUnits: exposure.underlyingUnits,
      marketUnit: exposure.quoteUnit,
      hedgeRatio: exposure.hedgeRatio,
      notionalUsd: exposure.notionalUsd,
      spotUsd: exposure.spotUsd,
      assumptions: exposure.assumptions,
      basisRisk: exposure.basisNote,
    },
    typicalMove: {
      oneStdDevFraction: typical,
      oneStdDevUsd: exposure.notionalUsd * typical,
      basis: `daily log-return standard deviation scaled by sqrt(${days}) from ${rets.length} real daily candles`,
    },
    sources: { price: mark, history: { source: candles.source, fetchedAt: candles.fetchedAt } },
  };
}

export async function listLaddersTool(conn: Connection, a: { asset?: Asset | undefined }) {
  const all = (await ladders(conn)).filter((g) => (a.asset ? g.underlying === a.asset : true));
  const live = all.filter((g) => isLive(g));
  return {
    noLiveLadder: live.length === 0,
    message:
      live.length === 0
        ? "No live ladder right now. Ladders are created on a schedule and expire; check again later."
        : undefined,
    ladders: live
      .sort((x, y) => x.expiryTs - y.expiryTs)
      .map((g) => ({
        key: g.key,
        asset: g.underlying,
        label: UNDERLYING_LABEL[g.underlying],
        expiresAt: iso(g.expiryTs),
        secondsLeft: g.expiryTs - Math.floor(Date.now() / 1000),
        strikes: g.markets.map((m) => ({
          strike: Number(m.rules.strikeE6) / 1e6,
          chancePriceAtOrAbove: m.yesPrice,
          funded: m.funded,
          poolValueUsd: poolValueUsd(m.state),
          market: m.rules.pmMarket.toBase58(),
        })),
        readAt: g.loadedAt,
      })),
    source: "on-chain: Ballastline settler market rules + PREDICT pm-AMM pool state (devnet)",
  };
}

export interface QuoteArgs extends ExposureArgs {
  coverage?: number | undefined;
  budget_usd?: number | undefined;
  ladder?: string | undefined;
}

async function plan(conn: Connection, a: QuoteArgs, quoter: PublicKey): Promise<HedgePlan> {
  const group = pickGroup(await ladders(conn), a.asset, a.ladder);
  try {
    return await planHedge(conn, {
      asset: a.asset,
      quantity: a.quantity,
      unit: a.unit,
      direction: a.direction,
      size:
        a.budget_usd !== undefined
          ? { kind: "budget", maxUsd: a.budget_usd }
          : { kind: "coverage", fraction: a.coverage ?? 1 },
      group,
      quoter,
    });
  } catch (e) {
    if (e instanceof HedgeError) throw new ToolError(e.message, "cannot_plan");
    throw e;
  }
}

function plainPlan(hp: HedgePlan) {
  const p = hp.plan;
  return {
    ladder: {
      key: hp.group.key,
      asset: hp.group.underlying,
      expiresAt: iso(hp.group.expiryTs),
    },
    exposure: {
      marketUnits: hp.exposure.underlyingUnits,
      marketUnit: hp.exposure.quoteUnit,
      notionalUsd: hp.exposure.notionalUsd,
      assumptions: hp.exposure.assumptions,
      basisRisk: hp.exposure.basisNote,
    },
    spot: hp.spot,
    protects: hp.protect === "rise" ? "against the price rising" : "against the price falling",
    tickets: p.tickets.map((t) => ({
      market: t.marketId,
      strike: t.strike,
      side:
        t.side === "yes"
          ? "YES (pays if price finishes at or above the strike)"
          : "NO (pays if price finishes below the strike)",
      payoffUsd: usd(t.payoffRaw),
      costUsd: usd(t.costRaw),
      chanceItPays: t.impliedChance,
    })),
    maxLossUsd: usd(p.maxCostRaw),
    maxPayoutUsd: usd(p.maxPayoutRaw),
    coverage: p.coverage,
    breakEvenPrice: p.breakEven,
    priceImpact: { max: p.maxImpact, average: p.avgImpact },
    warnings: p.warnings,
    suggestion:
      hp.suggestion === null
        ? null
        : {
            message:
              hp.suggestion.fraction > 0
                ? `This order is large for the pools. About ${(hp.suggestion.fraction * 100).toFixed(0)}% of it fits under the price-impact limit.`
                : "This order is too large for the pools even in small pieces.",
            fraction: hp.suggestion.fraction,
            maxCostUsd: usd(hp.suggestion.maxCostRaw),
          },
    exactOnChainPricing: hp.exact,
    notes: hp.notes,
    pricedAt: hp.pricedAt,
    payoffTable: p.payoffTable,
    disclosure:
      "Devnet demonstration with mock USDC. The cost shown is the most you can lose on the hedge.",
  };
}

export async function quoteHedgeTool(conn: Connection, a: QuoteArgs) {
  return plainPlan(await plan(conn, a, QUOTER));
}

export async function buildHedgeTxTool(conn: Connection, a: QuoteArgs & { buyer: string }) {
  const buyer = new PublicKey(a.buyer);
  const hp = await plan(conn, a, buyer).catch(async (e) => {
    // A buyer without mock USDC cannot simulate as themselves; price as the public quoter.
    if (e instanceof ToolError) throw e;
    return plan(conn, a, QUOTER);
  });
  const txs = await buildPurchaseTransactions(conn, buyer, hp);
  return {
    quote: plainPlan(hp),
    transactions: txs.map((t) => Buffer.from(t.serialize()).toString("base64")),
    how: "Unsigned base64 v0 transactions. The buyer is the fee payer and only signer. Sign and send them in order within about 60 seconds, or request new ones. Nothing here signs or sends for you.",
  };
}

export async function impliedDistributionTool(
  conn: Connection,
  a: { asset: Asset; ladder?: string | undefined },
) {
  const group = pickGroup(await ladders(conn), a.asset, a.ladder);
  const funded = group.markets.filter((m) => m.funded);
  const dist = impliedDistribution(
    funded.map((m) => ({ strike: Number(m.rules.strikeE6) / 1e6, probAbove: m.yesPrice })),
  );
  const spot = await new PhoenixClient().markPrice(ASSETS[a.asset].phoenixSymbol);
  return {
    ladder: { key: group.key, asset: a.asset, expiresAt: iso(group.expiryTs) },
    spot,
    bins: dist.bins,
    median: dist.median,
    meanInsideLadder: dist.meanInsideLadder,
    massInsideLadder: dist.massInsideLadder,
    adjustedRungs: dist.adjustedRungs,
    method:
      "Each market prices P(price >= strike). Differences between neighbouring strikes give the probability of landing between them; strike prices are forced into order where the pools disagree.",
    source: "on-chain pm-AMM pool prices (devnet), read " + group.loadedAt,
  };
}

export async function positionsTool(conn: Connection, a: { wallet: string }) {
  const pos = await loadPositions(conn, new PublicKey(a.wallet));
  return {
    wallet: a.wallet,
    positions: pos.map((p) => ({
      market: p.market.rules.pmMarket.toBase58(),
      asset: p.market.rules.underlying,
      strike: Number(p.market.rules.strikeE6) / 1e6,
      expiresAt: iso(p.market.rules.expiryTs),
      side: p.side,
      tokens: Number(p.tokensRaw) / 1e6,
      status: p.status,
      markUsd: p.markUsd,
      claimableUsd: usd(p.claimableRaw),
    })),
    totalMarkUsd: pos.reduce((s, p) => s + p.markUsd, 0),
    totalClaimableUsd: pos.reduce((s, p) => s + usd(p.claimableRaw), 0),
    source: "on-chain token balances and pm-AMM pool prices (devnet)",
  };
}

export async function settlementStatusTool(
  conn: Connection,
  a: { asset?: Asset | undefined; ladder?: string | undefined },
) {
  const groups = (await ladders(conn, 24 * 3600)).filter(
    (g) => (a.asset ? g.underlying === a.asset : true) && (a.ladder ? g.key === a.ladder : true),
  );
  const markets = groups.flatMap((g) => g.markets);
  const slots = await fetchSettlementSlots(
    conn,
    markets.map((m) => m.rules.pmMarket),
  );
  const now = Math.floor(Date.now() / 1000);
  return {
    markets: markets.map((m, i) => {
      const s = slots[i]?.settlement ?? null;
      return {
        market: m.rules.pmMarket.toBase58(),
        asset: m.rules.underlying,
        strike: Number(m.rules.strikeE6) / 1e6,
        expiresAt: iso(m.rules.expiryTs),
        phase: m.state.resolved
          ? "resolved"
          : m.rules.expiryTs > now
            ? "trading"
            : s
              ? s.status
              : "awaiting_proposal",
        resolvedWinningSide: m.state.resolved ? (m.state.winningSide === 1 ? "yes" : "no") : null,
        settlement: s && {
          status: s.status,
          outcome: s.outcome,
          priceSourceA: Number(s.priceAE6) / 1e6,
          priceSourceB: Number(s.priceBE6) / 1e6,
          sourcesAgree: s.sourcesAgree,
          sourcesFresh: s.sourcesFresh,
          proposedAt: iso(s.proposedAt),
          evidenceHash: s.evidenceHashHex,
          disputed: s.disputer !== null,
        },
      };
    }),
    source: "on-chain Ballastline settler accounts (devnet), within the last 24 hours",
  };
}

export async function compareWithPerpTool(
  conn: Connection,
  a: ExposureArgs & { leverage?: number | undefined },
) {
  const ph = new PhoenixClient();
  const sym = ASSETS[a.asset].phoenixSymbol;
  const days = a.horizon_days ?? 14;
  const [market, mark, candles, funding] = await Promise.all([
    ph.market(sym),
    ph.markPrice(sym),
    ph.candles(sym, "4h", 2500),
    ph.fundingHistory(sym),
  ]);
  const exposure = exposureOf({ ...a, horizon_days: days }, mark.value);
  const side = a.direction === "cost-rises" ? "long" : "short";
  const m = market.value;
  const lev = Math.min(a.leverage ?? 5, m.maxLeverage);
  const pos = perpPosition({
    side,
    units: exposure.underlyingUnits,
    entryPrice: mark.value,
    leverage: lev,
    maxLeverage: m.maxLeverage,
    maintenanceFactor: m.maintenancePercent / 100,
    takerFee: m.takerFee,
  });
  const fund = fundingEstimate(funding.value, side, pos.notionalUsd, days);
  let back = null;
  try {
    back = backtestLiquidations(
      candles.value,
      4,
      days,
      side,
      pos.liquidationDistance,
      m.maxLeverage,
      m.maintenancePercent / 100,
    );
  } catch {
    // not enough history for this horizon
  }
  let protection: unknown;
  try {
    const hp = await plan(conn, { ...a, horizon_days: days }, QUOTER);
    protection = {
      maxLossUsd: usd(hp.plan.maxCostRaw),
      maxPayoutUsd: usd(hp.plan.maxPayoutRaw),
      expiresAt: iso(hp.group.expiryTs),
      canBeLiquidated: false,
    };
  } catch {
    protection = { available: false, reason: "no live ladder for this asset right now" };
  }
  return {
    asset: a.asset,
    perp: {
      side,
      leverage: lev,
      maxLeverage: m.maxLeverage,
      notionalUsd: pos.notionalUsd,
      collateralUsd: pos.collateralUsd,
      liquidationPrice: pos.liquidationPrice,
      liquidationDistance: pos.liquidationDistance,
      entryFeeUsd: pos.entryFeeUsd,
      funding: fund,
      historicalLiquidation: back,
      note: "Estimate for one isolated position from Phoenix's published margin rules; live account health can differ. A perp has no fixed maximum loss: it ends when you close it or it is liquidated.",
    },
    protectionTickets: protection,
    sources: {
      market: { source: market.source, fetchedAt: market.fetchedAt },
      mark,
      candles: { source: candles.source, fetchedAt: candles.fetchedAt },
      funding: { source: funding.source, fetchedAt: funding.fetchedAt },
    },
  };
}
