/**
 * Creates (if missing) the SOL drip wallet and funds it from the deployer up to a fixed budget,
 * refusing to take the deployer below its floor. Prints only the public address and the key
 * file path; the secret is never printed.
 *
 *   tsx src/setup-drip-wallet.ts [--budget 1.0] [--deployer-floor 2.0]
 */
import { join } from "node:path";
import { connection, KEYS_DIR, keyFromEnvOrFile, loadOrCreateKey } from "./lib";
import { topUpWallet } from "./wallets";

const arg = (n: string, d: number) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? Number(process.argv[i + 1]) : d;
};

async function main() {
  const conn = connection();
  const budget = Math.round(arg("budget", 1.0) * 1e9);
  const floor = Math.round(arg("deployer-floor", 2.0) * 1e9);
  const drip = loadOrCreateKey("sol-drip");
  const deployer = keyFromEnvOrFile("deployer");
  const have = await conn.getBalance(drip.publicKey);
  const need = Math.max(0, budget - have);
  const deployerBal = await conn.getBalance(deployer.publicKey);
  if (need > 0) {
    if (deployerBal - need < floor) {
      throw new Error(
        `Refusing: sending ${need / 1e9} SOL would leave the deployer under ${floor / 1e9} SOL`,
      );
    }
    await topUpWallet(conn, deployer, drip.publicKey, budget, 0n);
  }
  console.log(`sol-drip address: ${drip.publicKey.toBase58()}`);
  console.log(`key file: ${join(KEYS_DIR, "sol-drip.json")}`);
  console.log(`drip SOL: ${(await conn.getBalance(drip.publicKey)) / 1e9}`);
  console.log(`deployer SOL: ${(await conn.getBalance(deployer.publicKey)) / 1e9}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
