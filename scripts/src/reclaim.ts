/**
 * Unwind a liquidity-provider wallet's positions on expired markets: withdraw
 * shares, redeem YES+NO pairs for USDC, and claim any winning remainder on
 * resolved markets. Safe to re-run; skips what it cannot do and reports it.
 */
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import type { Connection, Keypair, PublicKey } from "@solana/web3.js";
import {
  buildClaimIx,
  buildClaimLpResidualsIx,
  buildRedeemPairIx,
  buildWithdrawLiquidityIx,
  buyerAtaIxs,
  fetchLpPosition,
  fetchPmMarket,
  listMarketRules,
  tokenBalance,
} from "@ballastline/engine";
import { sendTx } from "./lib";
import { usdcBalance } from "./wallets";

export interface ReclaimResult {
  marketsTouched: number;
  recoveredRaw: bigint;
  skipped: string[];
}

export async function reclaimExpired(
  conn: Connection,
  lp: Keypair,
  opts: { onlyMarkets?: PublicKey[]; log?: (s: string) => void } = {},
): Promise<ReclaimResult> {
  const log = opts.log ?? (() => {});
  const now = Math.floor(Date.now() / 1000);
  const before = await usdcBalance(conn, lp.publicKey);
  const rules = await listMarketRules(conn);
  const skipped: string[] = [];
  let touched = 0;

  for (const r of rules) {
    if (opts.onlyMarkets && !opts.onlyMarkets.some((m) => m.equals(r.pmMarket))) continue;
    if (r.expiryTs >= now) continue;
    const st = await fetchPmMarket(conn, r.pmMarket);
    if (!st || now < st.endTs) continue;
    const pos = await fetchLpPosition(conn, r.pmMarket, lp.publicKey);
    const ata = (mint: PublicKey) => getAssociatedTokenAddressSync(mint, lp.publicKey, true);
    try {
      let did = false;
      if (pos && pos.shares > 0n && st.resolved && (st.reserveYes > 0 || st.reserveNo > 0)) {
        // Resolved: withdraw_liquidity is refused, claim_lp_residuals still works.
        await sendTx(
          conn,
          lp,
          [
            ...buyerAtaIxs(lp.publicKey, lp.publicKey, st),
            await buildClaimLpResidualsIx(conn, { signer: lp.publicKey, market: st }),
          ],
          [],
          600_000,
        );
        did = true;
      } else if (pos && pos.shares > 0n && !st.resolved) {
        await sendTx(
          conn,
          lp,
          [
            ...buyerAtaIxs(lp.publicKey, lp.publicKey, st),
            await buildWithdrawLiquidityIx(conn, {
              signer: lp.publicKey,
              market: st,
              shares: pos.shares,
            }),
          ],
          [],
          1_000_000,
        );
        did = true;
      }
      const yes = await tokenBalance(conn, ata(st.yesMint));
      const no = await tokenBalance(conn, ata(st.noMint));
      const pair = yes < no ? yes : no;
      if (pair > 0n) {
        const ix = await buildRedeemPairIx(conn, {
          signer: lp.publicKey,
          market: st,
          amountRaw: pair,
        });
        await sendTx(conn, lp, [ix], [], 600_000);
        did = true;
      }
      if (st.resolved) {
        const win = st.winningSide === 1 ? st.yesMint : st.noMint;
        const bal = await tokenBalance(conn, ata(win));
        if (bal > 0n) {
          const ix = await buildClaimIx(conn, { signer: lp.publicKey, market: st, amountRaw: bal });
          await sendTx(conn, lp, [ix], [], 600_000);
          did = true;
        }
      }
      if (did) {
        touched++;
        log(`reclaimed ${st.name}`);
      }
    } catch (e) {
      const msg = `${st.name}: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`;
      skipped.push(msg);
      log(`skipped ${msg}`);
    }
  }
  const after = await usdcBalance(conn, lp.publicKey);
  return { marketsTouched: touched, recoveredRaw: after - before, skipped };
}
