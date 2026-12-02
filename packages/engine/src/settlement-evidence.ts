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
import { assessSource, DEFAULT_POLICY, type FreshnessPolicy } from "./freshness";

export interface CollectedEvidence {
  snapshot: EvidenceSnapshot;
  hashed: HashedEvidence;
  priceAE6: bigint;
  priceBE6: bigint;
  outcome: Outcome;
  sourcesAgree: boolean;
  /** Both sources counted under the freshness policy. */
  sourcesFresh: boolean;
  warnings: string[];
}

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

type RawSource = {
  kind: SourceKind;
  source: string;
  url: string;
  priceE6: string;
  asOf: string;
  fetchedAt: string;
};

async function readSource(
  kind: SourceKind,
  underlying: string,
  conn: Connection,
  phoenix: PhoenixClient,
): Promise<RawSource> {
  const symbol = PHOENIX_SYMBOL[underlying as Underlying];
  if (!symbol) throw new Error(`Unsupported underlying "${underlying}"`);
  if (kind === "phoenixMark" || kind === "phoenixIndex") {
    // One call gives mark, index and the exchange's own timestamp for both.
    const s = await phoenix.latestStats(symbol);
    const v = kind === "phoenixMark" ? s.mark : s.oracle;
    return {
      kind,
      source: v.source,
      url: v.url,
      priceE6: priceToE6(v.value).toString(),
      asOf: v.asOf ?? v.fetchedAt,
      fetchedAt: v.fetchedAt,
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
    asOf: p.asOf ?? p.fetchedAt,
    fetchedAt: p.fetchedAt,
  };
}

export async function collectEvidence(opts: {
  conn: Connection;
  phoenix: PhoenixClient;
  market: PublicKey;
  rules: MarketRulesView;
  policy?: FreshnessPolicy;
}): Promise<CollectedEvidence> {
  const { rules } = opts;
  const policy = opts.policy ?? DEFAULT_POLICY;
  if (rules.sources.length < 2) throw new Error("Rules list fewer than two sources");
  const raw = await Promise.all(
    rules.sources.slice(0, 2).map((k) => readSource(k, rules.underlying, opts.conn, opts.phoenix)),
  );

  const sources: EvidenceSource[] = raw.map((r) => {
    const a = assessSource(
      r.kind,
      Date.parse(r.asOf) / 1000,
      Date.parse(r.fetchedAt) / 1000,
      rules.expiryTs,
      policy,
    );
    return {
      ...r,
      ageAtExpirySecs: a.ageAtExpirySecs,
      ageAtReadSecs: a.ageAtReadSecs,
      counted: a.counted,
      reason: a.reason,
    };
  });

  const a = BigInt(sources[0]!.priceE6);
  const b = BigInt(sources[1]!.priceE6);
  const agree = pricesAgree(a, b, rules.toleranceBps);
  const fresh = sources.every((s) => s.counted);
  const outcome = outcomeFor(rules, a, b);

  const warnings: string[] = [];
  for (const s of sources) if (!s.counted) warnings.push(`${s.source}: ${s.reason}`);
  if (!fresh) {
    warnings.push(
      "Fewer than two fresh sources: auto-finalize is disabled and the 2-of-3 resolver set will settle this market.",
    );
  }
  if (!agree) {
    warnings.push(
      "Sources disagree beyond tolerance: only the resolver set can settle this market.",
    );
  }

  const snapshot: EvidenceSnapshot = {
    version: 2,
    market: opts.market.toBase58(),
    underlying: rules.underlying,
    strikeE6: rules.strikeE6.toString(),
    comparator: rules.comparator,
    expiryTs: rules.expiryTs,
    toleranceBps: rules.toleranceBps,
    sources,
    referencePriceE6: ((a + b) / 2n).toString(),
    sourcesAgree: agree,
    sourcesFresh: fresh,
    policy: {
      maxAgeBeforeExpirySecs: { ...policy.maxAgeBeforeExpirySecs },
      maxLagAfterExpirySecs: policy.maxLagAfterExpirySecs,
    },
    outcome,
  };
  return {
    snapshot,
    hashed: hashEvidence(snapshot),
    priceAE6: a,
    priceBE6: b,
    outcome,
    sourcesAgree: agree,
    sourcesFresh: fresh,
    warnings,
  };
}
