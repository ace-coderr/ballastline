/**
 * Market factory CLI. Creates one strike ladder and seeds it.
 *
 *   tsx src/factory.ts --underlying GOLD --expires-in-mins 60 [--rungs 9] [--seed 20]
 *
 * Guards (so a schedule can run unattended without wasting funds):
 *  - refuses when the underlying market is closed (commodity perps follow CME hours)
 *    or would be closed at expiry;
 *  - refuses when a live ladder for the same underlying already expires within an hour
 *    of the requested expiry (avoids duplicate ladders);
 *  - refuses when the liquidity wallet cannot cover the seed.
 */
import { PublicKey } from "@solana/web3.js";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  listMarketRules,
  PHOENIX_SYMBOL,
  PhoenixClient,
  rawToUsdc,
  usdcToRaw,
  type Underlying,
} from "@ballastline/engine";
import { createLadder } from "./ladder-factory";
import { connection, keyFromEnvOrFile } from "./lib";
import { usdcBalance } from "./wallets";

const here = dirname(fileURLToPath(import.meta.url));

function arg(name: string, fallback?: string): string {
  const i = process.argv.indexOf(`--${name}`);
  const v = i >= 0 ? process.argv[i + 1] : fallback;
  if (v === undefined) throw new Error(`Missing --${name}`);
  return v;
}

async function main() {
  const underlying = arg("underlying") as Underlying;
  if (!(underlying in PHOENIX_SYMBOL)) throw new Error(`Unknown underlying ${underlying}`);
  const expiresMins = Number(arg("expires-in-mins"));
  const rungs = Number(arg("rungs", "9"));
  const seed = arg("seed", "20");
  const window = Number(arg("dispute-window-secs", "120"));
  if (!(expiresMins >= 6)) throw new Error("pm-AMM needs at least 5 minutes; use >= 6");

  const conn = connection();
  const factory = keyFromEnvOrFile("factory", "FACTORY_KEY");
  const lp = keyFromEnvOrFile("liquidity", "LIQUIDITY_KEY");
  const resolverKeys = (
    JSON.parse(readFileSync(join(here, "..", "..", "config", "resolvers.json"), "utf8")) as {
      resolvers: string[];
    }
  ).resolvers.map((s) => new PublicKey(s)) as [PublicKey, PublicKey, PublicKey];

  // Market hours: the market must be open now and still open at expiry.
  const info = await new PhoenixClient().market(PHOENIX_SYMBOL[underlying]);
  const expiryMs = Date.now() + expiresMins * 60_000;
  if (!info.value.tradingOpen) {
    console.log(`SKIP: ${underlying} is not trading right now (${info.source}).`);
    return;
  }
  const next = info.value.nextTransitionUtc ? Date.parse(info.value.nextTransitionUtc) : null;
  if (next !== null && next < expiryMs) {
    console.log(
      `SKIP: ${underlying} market state changes at ${info.value.nextTransitionUtc}, before the requested expiry.`,
    );
    return;
  }

  // Duplicate guard.
  const nowSec = Math.floor(Date.now() / 1000);
  const dup = (await listMarketRules(conn)).some(
    (r) =>
      r.underlying === underlying &&
      Math.abs(r.expiryTs - expiryMs / 1000) < 3600 &&
      r.expiryTs > nowSec,
  );
  if (dup) {
    console.log(`SKIP: a live ${underlying} ladder already expires within an hour of that time.`);
    return;
  }

  const need = usdcToRaw(seed) * BigInt(rungs);
  const have = await usdcBalance(conn, lp.publicKey);
  if (have < need) {
    console.log(`SKIP: liquidity wallet has $${rawToUsdc(have)}, needs $${rawToUsdc(need)}.`);
    return;
  }

  const res = await createLadder(conn, factory, lp, {
    underlying,
    expiresInSecs: Math.round(expiresMins * 60),
    rungs,
    seedUsdc: seed,
    disputeWindowSecs: window,
    bondUsdc: "1",
    toleranceBps: underlying === "GOLD" || underlying === "SOL" ? 100 : 150,
    resolvers: resolverKeys,
  });
  console.log(
    `Created ${res.markets.length} ${underlying} markets expiring ${new Date(res.expiryTs * 1000).toISOString()}`,
  );
  for (const m of res.markets) console.log(`  ${m.strike}  ${m.address.toBase58()}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
