/**
 * Unwind the liquidity-provider wallet's positions on expired markets:
 * withdraw shares, redeem YES+NO pairs for USDC, and claim any winning
 * remainder on resolved markets. Safe to re-run.
 *
 *   tsx src/reclaim-lp.ts [keyName]     (default keyName: deployer)
 */
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  buildClaimIx,
  buildRedeemPairIx,
  buildWithdrawLiquidityIx,
  buyerAtaIxs,
  DEVNET_USDC_MINT,
  fetchLpPosition,
  fetchPmMarket,
  listMarketRules,
  rawToUsdc,
  tokenBalance,
} from "@ballastline/engine";
import { connection, keyFromEnvOrFile, sendTx } from "./lib";

async function main() {
  const conn = connection();
  const lp = keyFromEnvOrFile(process.argv[2] ?? "deployer");
  const now = Math.floor(Date.now() / 1000);
  const usdcAta = getAssociatedTokenAddressSync(DEVNET_USDC_MINT, lp.publicKey, true);
  const startUsdc = await tokenBalance(conn, usdcAta);
  const rules = await listMarketRules(conn);
  console.log(`${rules.length} markets; LP wallet holds $${rawToUsdc(startUsdc)}`);

  for (const r of rules) {
    const st = await fetchPmMarket(conn, r.pmMarket);
    if (!st || now < st.endTs) continue;
    const pos = await fetchLpPosition(conn, r.pmMarket, lp.publicKey);
    const ata = (mint: typeof st.yesMint) =>
      getAssociatedTokenAddressSync(mint, lp.publicKey, true);
    try {
      if (pos && pos.shares > 0n) {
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
      }
      if (st.resolved) {
        const win = st.winningSide === 1 ? st.yesMint : st.noMint;
        const bal = await tokenBalance(conn, ata(win));
        if (bal > 0n) {
          const ix = await buildClaimIx(conn, { signer: lp.publicKey, market: st, amountRaw: bal });
          await sendTx(conn, lp, [ix], [], 600_000);
        }
      }
    } catch (e) {
      console.log(
        `  ${st.name}: skipped (${e instanceof Error ? e.message.split("\n")[0] : String(e)})`,
      );
    }
  }
  const endUsdc = await tokenBalance(conn, usdcAta);
  console.log(`LP wallet now holds $${rawToUsdc(endUsdc)} (+$${rawToUsdc(endUsdc - startUsdc)})`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
