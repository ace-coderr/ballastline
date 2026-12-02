/**
 * Prepare the dedicated automation wallets and publish the resolver set.
 *
 *  - `liquidity`: seeds ladders in the scheduled factory workflow. It is a separate key
 *    from the deployer (the settler's upgrade authority), which must never sit in CI.
 *  - `factory`: the compiled-in market creator.
 *  - `settle-bot`: posts proposals and bonds.
 *
 * Writes the PUBLIC resolver keys to config/resolvers.json. Secrets stay in the keys dir.
 */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { rawToUsdc, usdcToRaw } from "@ballastline/engine";
import { connection, keyFromEnvOrFile, loadOrCreateKey, sol } from "./lib";
import { topUpWallet, usdcBalance } from "./wallets";

const here = dirname(fileURLToPath(import.meta.url));

async function main() {
  const conn = connection();
  const deployer = keyFromEnvOrFile("deployer");
  const liquidity = loadOrCreateKey("liquidity");
  const factory = keyFromEnvOrFile("factory");
  const bot = keyFromEnvOrFile("settle-bot");
  const resolvers = [1, 2, 3].map((i) => loadOrCreateKey(`resolver-${i}`).publicKey.toBase58());

  // Targets can be overridden for a quick top-up: SETUP_LIQUIDITY_SOL etc. (in SOL).
  const lam = (env: string, dflt: number) => Math.round(Number(process.env[env] ?? dflt) * 1e9);
  const usdc = (env: string, dflt: string) => usdcToRaw(process.env[env] ?? dflt);
  await topUpWallet(
    conn,
    deployer,
    liquidity.publicKey,
    lam("SETUP_LIQUIDITY_SOL", 0.8),
    usdc("SETUP_LIQUIDITY_USDC", "500"),
  );
  await topUpWallet(conn, deployer, factory.publicKey, lam("SETUP_FACTORY_SOL", 0.2), 0n);
  await topUpWallet(
    conn,
    deployer,
    bot.publicKey,
    lam("SETUP_BOT_SOL", 0.3),
    usdc("SETUP_BOT_USDC", "30"),
  );

  writeFileSync(
    join(here, "..", "..", "config", "resolvers.json"),
    `${JSON.stringify(
      {
        note: "Public keys of the 2-of-3 escalation resolver set used for demo markets. In this devnet demo all three are controlled by the Ballastline team.",
        resolvers,
      },
      null,
      2,
    )}\n`,
  );
  for (const [name, k] of [
    ["deployer (upgrade authority; keep OUT of CI)", deployer],
    ["liquidity", liquidity],
    ["factory", factory],
    ["settle-bot", bot],
  ] as const) {
    console.log(
      `${name.padEnd(46)} ${k.publicKey.toBase58()}  ${sol(await conn.getBalance(k.publicKey))} SOL  $${rawToUsdc(await usdcBalance(conn, k.publicKey))}`,
    );
  }
  console.log("resolvers:", resolvers.join(", "));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
