/** Debug helper: simulate a buy on one market as the demo trader and print the raw logs. */
import { ComputeBudgetProgram, PublicKey, Transaction } from "@solana/web3.js";
import {
  buildBuyIx,
  buyerAtaIxs,
  feeAtaIxs,
  fetchPmMarket,
  listMarketRules,
  usdcToRaw,
} from "@ballastline/engine";
import { connection, loadOrCreateKey } from "./lib";

async function main() {
  const conn = connection();
  const trader = loadOrCreateKey("demo-trader");
  const arg = process.argv[2]!;
  const market =
    arg.length > 30
      ? new PublicKey(arg)
      : (await listMarketRules(conn)).find((r) => r.pmMarket.toBase58().startsWith(arg))!.pmMarket;
  const side = (process.argv[3] ?? "yes") as "yes" | "no";
  const amount = usdcToRaw(process.argv[4] ?? "1");
  const st = await fetchPmMarket(conn, market);
  if (!st) throw new Error("no such market");
  console.log(
    "market",
    st.name,
    "ends",
    new Date(st.endTs * 1000).toISOString(),
    "resolved",
    st.resolved,
  );
  const ix = await buildBuyIx(conn, {
    signer: trader.publicKey,
    market: st,
    side,
    mode: "buy",
    amountInRaw: amount,
    minOutputRaw: 0n,
  });
  const tx = new Transaction().add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }),
    ...buyerAtaIxs(trader.publicKey, trader.publicKey, st),
    ...feeAtaIxs(trader.publicKey, st),
    ix,
  );
  tx.feePayer = trader.publicKey;
  tx.recentBlockhash = (await conn.getLatestBlockhash()).blockhash;
  const sim = await conn.simulateTransaction(tx);
  console.log("err:", JSON.stringify(sim.value.err));
  console.log((sim.value.logs ?? []).slice(-12).join("\n"));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
