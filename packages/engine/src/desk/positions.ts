/** What a wallet holds in ladder markets, valued at the pool mid or at settlement. */
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import type { Connection, PublicKey } from "@solana/web3.js";
import { loadLadders, strikeOf, type LadderGroup, type LadderMarket } from "./ladders";

export type PositionSide = "yes" | "no";

export interface WalletPosition {
  market: LadderMarket;
  side: PositionSide;
  tokensRaw: bigint;
  /** open: trading. awaiting: ended, not settled yet. won / lost: settled. */
  status: "open" | "awaiting" | "won" | "lost";
  /** Pool-implied value of one token, 0..1 (only meaningful for open and awaiting). */
  markPerToken: number;
  /** Mark-to-market in USD: pool mid for open positions, 1 or 0 once settled. */
  markUsd: number;
  claimableRaw: bigint;
}

/** Every position the wallet holds in any ladder market ended within the last 7 days or still live. */
export async function loadPositions(
  conn: Connection,
  wallet: PublicKey,
  /** Ladders already read by the caller (saves a second read). Default: the last 7 days. */
  loaded?: LadderGroup[],
): Promise<WalletPosition[]> {
  const groups = loaded ?? (await loadLadders(conn, { recentSecs: 7 * 86_400 }));
  const markets = groups.flatMap((g) => g.markets).filter((m) => m.funded || m.state.resolved);
  const atas = markets.flatMap((m) => [
    getAssociatedTokenAddressSync(m.state.yesMint, wallet, true),
    getAssociatedTokenAddressSync(m.state.noMint, wallet, true),
  ]);
  const balances: bigint[] = [];
  for (let i = 0; i < atas.length; i += 100) {
    const infos = await conn.getMultipleAccountsInfo(atas.slice(i, i + 100));
    for (const info of infos) {
      balances.push(
        info && info.data.length >= 72 ? Buffer.from(info.data).readBigUInt64LE(64) : 0n,
      );
    }
  }
  const now = Math.floor(Date.now() / 1000);
  const out: WalletPosition[] = [];
  markets.forEach((m, i) => {
    for (const [k, side] of [
      [0, "yes"],
      [1, "no"],
    ] as const) {
      const tokensRaw = balances[i * 2 + k]!;
      if (tokensRaw === 0n) continue;
      const tokens = Number(tokensRaw) / 1e6;
      const settled = m.state.resolved;
      const winSide: PositionSide | null = !settled
        ? null
        : m.state.winningSide === 1
          ? "yes"
          : "no";
      const per = side === "yes" ? m.yesPrice : 1 - m.yesPrice;
      const status: WalletPosition["status"] = settled
        ? side === winSide
          ? "won"
          : "lost"
        : m.rules.expiryTs > now
          ? "open"
          : "awaiting";
      out.push({
        market: m,
        side,
        tokensRaw,
        status,
        markPerToken: per,
        markUsd: status === "won" ? tokens : status === "lost" ? 0 : tokens * per,
        claimableRaw: status === "won" ? tokensRaw : 0n,
      });
    }
  });
  return out.sort(
    (a, b) =>
      b.market.rules.expiryTs - a.market.rules.expiryTs || strikeOf(a.market) - strikeOf(b.market),
  );
}
