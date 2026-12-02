/**
 * Devnet init test: the factory registers one real GOLD market through the
 * deployed settler and we verify that the settler PDA is the pm-AMM authority.
 *
 *   BALLASTLINE_KEYS=<dir> pnpm --filter @ballastline/scripts exec tsx src/devnet-init.ts
 */
import {
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import {
  buildRegisterMarketIx,
  DEVNET_USDC_MINT,
  explorerAddress,
  fetchMarketRules,
  PhoenixClient,
  pmMarketPda,
  readPyth,
  settlerAuthorityPda,
  SETTLER_PROGRAM_ID,
  usdcToRaw,
} from "@ballastline/engine";
import { connection, keyFromEnvOrFile, loadOrCreateKey, sendTx, sol, topUp } from "./lib";

async function main() {
  const conn = connection();
  const deployer = keyFromEnvOrFile("deployer");
  const factory = keyFromEnvOrFile("factory");
  const resolvers = [1, 2, 3].map((i) => loadOrCreateKey(`resolver-${i}`));
  const authority = settlerAuthorityPda();

  console.log("Settler program:", SETTLER_PROGRAM_ID.toBase58());
  const before = {
    factory: await conn.getBalance(factory.publicKey),
    authority: await conn.getBalance(authority),
  };

  // 1. Fund the two accounts that pay rent: the factory (rules account) and the
  //    authority PDA (pm-AMM market, mints, vault, metadata).
  await topUp(conn, deployer, factory.publicKey, 200_000_000, 300_000_000);
  await topUp(conn, deployer, authority, 150_000_000, 200_000_000);

  // 2. Real data for the strike: Phoenix GOLD mark, cross-checked against Pyth.
  const phoenix = new PhoenixClient();
  const mark = await phoenix.markPrice("GOLD");
  const pyth = await readPyth(conn, "GOLD");
  console.log(
    `GOLD  Phoenix ${mark.value} (${mark.fetchedAt})  Pyth ${pyth.value.toFixed(2)} (as of ${pyth.asOf}${pyth.stale ? ", STALE" : ""})`,
  );
  const strike = Math.round(mark.value / 10) * 10;

  // 3. The PDA needs a USDC account before anyone can trade (pm-AMM creator fee).
  const pdaUsdc = getAssociatedTokenAddressSync(DEVNET_USDC_MINT, authority, true);
  await sendTx(conn, factory, [
    createAssociatedTokenAccountIdempotentInstruction(
      factory.publicKey,
      pdaUsdc,
      authority,
      DEVNET_USDC_MINT,
    ),
  ]);

  // 4. Register a market that ends in 7 minutes (pm-AMM minimum is 5).
  const marketId = BigInt(Date.now());
  const endTs = Math.floor(Date.now() / 1000) + 7 * 60;
  const market = pmMarketPda(marketId);
  const ix = await buildRegisterMarketIx(conn, {
    marketId,
    endTs,
    name: `GOLD>=${strike} INIT TEST`,
    initialPriceBps: 5_000,
    underlying: "GOLD",
    strikeE6: usdcToRaw(String(strike)),
    comparator: "above",
    sources: ["phoenixMark", "pythPush"],
    toleranceBps: 100,
    disputeWindowSecs: 120,
    bondAmountRaw: usdcToRaw("1"),
    resolverSet: [resolvers[0]!.publicKey, resolvers[1]!.publicKey, resolvers[2]!.publicKey],
    collateralMint: DEVNET_USDC_MINT,
    creator: factory.publicKey,
  });
  console.log(`Registering market ${market.toBase58()} (id ${marketId}), strike ${strike}`);
  await sendTx(conn, factory, [ix]);

  // 5. Verify on chain.
  const rules = await fetchMarketRules(conn, market);
  if (!rules) throw new Error("rules account missing after register_market");
  const info = await conn.getAccountInfo(market);
  if (!info) throw new Error("pm-AMM market account missing");
  const authorityOnChain = new (await import("@solana/web3.js")).PublicKey(
    info.data.subarray(8, 40),
  );
  const ok = authorityOnChain.equals(authority);
  console.log("\nINIT TEST RESULT:", ok ? "PASS" : "FAIL");
  console.log("  pm-AMM market owner :", info.owner.toBase58());
  console.log(
    "  market.authority    :",
    authorityOnChain.toBase58(),
    ok ? "(= settler PDA)" : "(MISMATCH)",
  );
  console.log("  rules               :", {
    underlying: rules.underlying,
    strike: Number(rules.strikeE6) / 1e6,
    comparator: rules.comparator,
    sources: rules.sources,
    sameVenueOnly: rules.sameVenueOnly,
    expiry: new Date(rules.expiryTs * 1000).toISOString(),
    windowSecs: rules.disputeWindowSecs,
    bond: Number(rules.bondAmountRaw) / 1e6,
  });
  console.log("  market page         :", explorerAddress(market.toBase58()));

  const after = {
    factory: await conn.getBalance(factory.publicKey),
    authority: await conn.getBalance(authority),
  };
  console.log(
    `  SOL spent by factory+PDA (excluding top-ups): ${sol(before.factory + before.authority - after.factory - after.authority)}`,
  );
  if (!ok) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
