/**
 * Unwind the liquidity-provider wallet's positions on expired markets.
 *
 *   tsx src/reclaim-lp.ts [keyName]     (default keyName: deployer)
 */
import { rawToUsdc } from "@ballastline/engine";
import { connection, keyFromEnvOrFile } from "./lib";
import { reclaimExpired } from "./reclaim";
import { usdcBalance } from "./wallets";

async function main() {
  const conn = connection();
  const lp = keyFromEnvOrFile(process.argv[2] ?? "deployer");
  console.log(`LP wallet holds $${rawToUsdc(await usdcBalance(conn, lp.publicKey))}`);
  const r = await reclaimExpired(conn, lp, { log: console.log });
  console.log(
    `Recovered $${rawToUsdc(r.recoveredRaw)} from ${r.marketsTouched} markets; ${r.skipped.length} skipped.`,
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
