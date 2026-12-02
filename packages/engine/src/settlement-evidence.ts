/** Gather the source prices for a settlement proposal and build the evidence snapshot. */
import type { Connection, PublicKey } from "@solana/web3.js";
import type { MarketRulesView, Outcome, SourceKind } from "./chain/settler";
import { PHOENIX_SYMBOL, type PhoenixClient, type Underlying } from "./data/phoenix";
import { PYTH_FEED_ID, readPyth } from "./data/pyth";
import {
  hashEvidence,
  priceToE6,
  type EvidenceSnapshot,
  type EvidenceSource,
  type HashedEvidence,
} from "./evidence";

export interface CollectedEvidence {
  snapshot: EvidenceSnapshot;
  hashed: HashedEvidence;
  priceAE6: bigint;
  priceBE6: bigint;
  outcome: Outcome;
  sourcesAgree: boolean;
  warnings: string[];
}

const iso = (d: string | undefined, fallback: string) => d ?? fallback;

/** Mirror of the on-chain agreement test (diff*20000 <= tol*(a+b)). */
export function pricesAgree(a: bigint, b: bigint, toleranceBps: number): boolean {
  const diff = a > b ? a - b : b - a;
  return diff * 20_000n <= BigInt(toleranceBps) * (a + b);
}

/** Mirror of the on-chain outcome rule. */
export function outcomeFor(
  rules: Pick<MarketRulesView, "strikeE6" | "comparator">,
  a: bigint,
  b: bigint,
): Outcome {
  const reference = (a + b) / 2n;
  const yes =
    rules.comparator === "above" ? reference >= rules.strikeE6 : reference < rules.strikeE6;
  return yes ? "yes" : "no";
}

async function readSource(
  kind: SourceKind,
  underlying: string,
  conn: Connection,
  phoenix: PhoenixClient,
): Promise<EvidenceSource & { stale: boolean }> {
  const symbol = PHOENIX_SYMBOL[underlying as Underlying];
  if (!symbol) throw new Error(`Unsupported underlying "${underlying}"`);
  if (kind === "phoenixMark") {
    const m = await phoenix.markPrice(symbol);
    return {
      kind,
      source: m.source,
      url: m.url,
      priceE6: priceToE6(m.value).toString(),
      asOf: iso(m.asOf, m.fetchedAt),
      fetchedAt: m.fetchedAt,
      stale: false,
    };
  }
  if (kind === "phoenixIndex") {
    const s = await phoenix.latestStats(symbol);
    return {
      kind,
      source: s.oracle.source,
      url: s.oracle.url,
      priceE6: priceToE6(s.oracle.value).toString(),
      asOf: iso(s.oracle.asOf, s.oracle.fetchedAt),
      fetchedAt: s.oracle.fetchedAt,
      stale: false,
    };
  }
  const feed = underlying as keyof typeof PYTH_FEED_ID;
  if (!(feed in PYTH_FEED_ID)) throw new Error(`No fresh Pyth feed configured for ${underlying}`);
  const p = await readPyth(conn, feed);
  return {
    kind,
    source: p.source,
    url: p.url,
    priceE6: priceToE6(p.value).toString(),
    asOf: iso(p.asOf, p.fetchedAt),
    fetchedAt: p.fetchedAt,
    stale: p.stale === true,
  };
}

export async function collectEvidence(opts: {
  conn: Connection;
  phoenix: PhoenixClient;
  market: PublicKey;
  rules: MarketRulesView;
}): Promise<CollectedEvidence> {
  const { rules } = opts;
  if (rules.sources.length < 2) throw new Error("Rules list fewer than two sources");
  const read = await Promise.all(
    rules.sources.slice(0, 2).map((k) => readSource(k, rules.underlying, opts.conn, opts.phoenix)),
  );
  const a = BigInt(read[0]!.priceE6);
  const b = BigInt(read[1]!.priceE6);
  const agree = pricesAgree(a, b, rules.toleranceBps);
  const outcome = outcomeFor(rules, a, b);
  const warnings: string[] = [];
  for (const r of read) {
    if (r.stale)
      warnings.push(`${r.source} is stale (as of ${r.asOf}); the two sources are a weaker pair.`);
    const lag = (Date.parse(r.asOf) / 1000 - rules.expiryTs) / 60;
    if (lag < -15) warnings.push(`${r.source} predates expiry by ${(-lag).toFixed(0)} minutes.`);
  }
  if (!agree)
    warnings.push(
      "Sources disagree beyond tolerance: only the resolver set can settle this market.",
    );
  const sources: EvidenceSource[] = read.map(({ stale: _stale, ...s }) => s);
  const snapshot: EvidenceSnapshot = {
    version: 1,
    market: opts.market.toBase58(),
    underlying: rules.underlying,
    strikeE6: rules.strikeE6.toString(),
    comparator: rules.comparator,
    expiryTs: rules.expiryTs,
    toleranceBps: rules.toleranceBps,
    sources,
    referencePriceE6: ((a + b) / 2n).toString(),
    sourcesAgree: agree,
    outcome,
  };
  return {
    snapshot,
    hashed: hashEvidence(snapshot),
    priceAE6: a,
    priceBE6: b,
    outcome,
    sourcesAgree: agree,
    warnings,
  };
}
