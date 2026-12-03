/**
 * Creates (if missing) the API fee-payer wallet and tops it up with a little devnet SOL from
 * the liquidity wallet. This key only pays network fees for x402 payments; it holds no USDC.
 * Prints the public key and, with --print-secret, the JSON to paste into the Vercel env var
 * API_FEE_PAYER_KEY (that secret goes only into Vercel, never into the repo or chat).
 *
 *   tsx src/setup-api-wallet.ts [--sol 0.05] [--print-secret]
 */
import { connection, keyFromEnvOrFile, loadOrCreateKey } from "./lib";
import { topUpWallet } from "./wallets";

async function main() {
  const conn = connection();
  const i = process.argv.indexOf("--sol");
  const sol = i >= 0 ? Number(process.argv[i + 1]) : 0.05;
  const payer = loadOrCreateKey("api-fee-payer");
  const lp = keyFromEnvOrFile("liquidity", "LIQUIDITY_KEY");
  await topUpWallet(conn, lp, payer.publicKey, Math.round(sol * 1e9), 0n);
  console.log(`api-fee-payer ${payer.publicKey.toBase58()}`);
  console.log(`  SOL ${(await conn.getBalance(payer.publicKey)) / 1e9}`);
  if (process.argv.includes("--print-secret")) {
    console.log(
      `  secret (paste into Vercel only): ${JSON.stringify(Array.from(payer.secretKey))}`,
    );
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
