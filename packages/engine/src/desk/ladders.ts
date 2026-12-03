/** Loading ladders from chain: registered markets grouped into ladders (underlying + expiry). */
import type { Connection } from "@solana/web3.js";
import { fetchPmMarkets, yesPrice, type PmMarketState } from "../chain/pmamm";
import { listMarketRules, type MarketRulesView } from "../chain/settler";

export interface LadderMarket {
  rules: MarketRulesView;
  state: PmMarketState;
  /** Market-implied probability that price finishes at or above the strike. */
  yesPrice: number;
  funded: boolean;
}

export interface LadderGroup {
  key: string;
  underlying: string;
  expiryTs: number;
  markets: LadderMarket[]; // ascending strike
  loadedAt: string;
}

/**
 * Registered markets (and their pool state) grouped into ladders. Only markets that expire
 * after `now - recentSecs` are read, so callers do not touch the long tail of old markets.
 */
export async function loadLadders(
  conn: Connection,
  opts: { filter?: (r: MarketRulesView) => boolean; recentSecs?: number } = {},
): Promise<LadderGroup[]> {
  const cutoff = Math.floor(Date.now() / 1000) - (opts.recentSecs ?? 3 * 3600);
  const rules = (await listMarketRules(conn))
    .filter((r) => r.expiryTs > cutoff)
    .filter(opts.filter ?? (() => true));
  const states = await fetchPmMarkets(
    conn,
    rules.map((r) => r.pmMarket),
  );
  const loadedAt = new Date().toISOString();
  const groups = new Map<string, LadderGroup>();
  rules.forEach((r, i) => {
    const s = states[i];
    if (!s) return;
    const key = `${r.underlying}@${r.expiryTs}`;
    const g = groups.get(key) ?? {
      key,
      underlying: r.underlying,
      expiryTs: r.expiryTs,
      markets: [],
      loadedAt,
    };
    g.markets.push({ rules: r, state: s, yesPrice: yesPrice(s), funded: s.lZero > 0 });
    groups.set(key, g);
  });
  const out = [...groups.values()];
  for (const g of out) g.markets.sort((a, b) => Number(a.rules.strikeE6 - b.rules.strikeE6));
  return out.sort((a, b) => b.expiryTs - a.expiryTs);
}

export const strikeOf = (m: LadderMarket) => Number(m.rules.strikeE6) / 1e6;

export const UNDERLYING_LABEL: Record<string, string> = {
  GOLD: "Gold (per troy ounce)",
  WTI: "Oil, WTI crude (per barrel)",
  COPPER: "Copper (per pound)",
  SOL: "SOL",
};
