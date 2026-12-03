/**
 * Market factory CLI. Creates one strike ladder and seeds it.
 *
 *   tsx src/factory.ts --underlying GOLD --expires-in-mins 60 [--rungs 7] [--seed 100]
 *   tsx src/factory.ts --underlying WTI --expires-at 2026-12-16T14:00:00Z --max-live 4
 *
 * Guards (so a schedule can run unattended without wasting funds):
 *  - refuses when the underlying market is closed (commodity perps follow CME hours)
 *    or would be closed at expiry;
 *  - refuses when a live ladder for the same underlying already expires within an hour
 *    of the requested expiry (avoids duplicate ladders);
 *  - keeps at most 2 ladders live at a time;
 *  - reclaims liquidity from expired markets first, then asks the official pm-AMM
 *    faucet once (one wallet, no rotation) only if still short of mock USDC;
 *  - refuses early when there is not enough devnet SOL for market rent.
 */
import { PublicKey } from "@solana/web3.js";
import { appendFileSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  listMarketRules,
  PHOENIX_SYMBOL,
  PhoenixClient,
  rawToUsdc,
  settlerAuthorityPda,
  usdcToRaw,
  type Underlying,
} from "@ballastline/engine";
import { requestFaucet } from "./faucet";
import { createLadder } from "./ladder-factory";
import { connection, keyFromEnvOrFile } from "./lib";
import { reclaimExpired } from "./reclaim";
import { usdcBalance } from "./wallets";

const here = dirname(fileURLToPath(import.meta.url));
/** Ladders hold liquidity until expiry; keeping few live keeps the mock-USDC float small. */
const MAX_LIVE_LADDERS = 2;

/**
 * True when `ms` falls inside the CME Globex week with `marginMins` to spare on both sides.
 * Winter schedule (US central time = UTC-6): open Sunday 23:00 UTC to Friday 22:00 UTC,
 * with a daily break 22:00-23:00 UTC. Valid for Nov-Mar; summer time shifts it an hour.
 * Exchange holidays are not modelled, so keep long-dated expiries away from them.
 */
function cmeOpenWithMargin(ms: number, marginMins: number): boolean {
  const ok = (t: number) => {
    const d = new Date(t);
    const dow = d.getUTCDay(); // 0 Sun .. 6 Sat
    const hr = d.getUTCHours() + d.getUTCMinutes() / 60;
    if (dow === 6) return false;
    if (dow === 0) return hr >= 23;
    if (dow === 5 && hr >= 22) return false;
    return !(hr >= 22 && hr < 23);
  };
  const m = marginMins * 60_000;
  return ok(ms) && ok(ms - m) && ok(ms + m);
}

function arg(name: string, fallback?: string): string {
  const i = process.argv.indexOf(`--${name}`);
  const v = i >= 0 ? process.argv[i + 1] : fallback;
  if (v === undefined) throw new Error(`Missing --${name}`);
  return v;
}

async function main() {
  const underlying = arg("underlying") as Underlying;
  if (!(underlying in PHOENIX_SYMBOL)) throw new Error(`Unknown underlying ${underlying}`);
  // Either a duration or a fixed instant (long-dated ladders pin the expiry to an open session).
  const expiresAt = process.argv.includes("--expires-at") ? arg("expires-at") : null;
  let expiresMins: number;
  if (expiresAt) {
    const ms = Date.parse(expiresAt);
    if (!Number.isFinite(ms)) throw new Error(`--expires-at is not a date: ${expiresAt}`);
    expiresMins = (ms - Date.now()) / 60_000;
  } else {
    expiresMins = Number(arg("expires-in-mins"));
  }
  const rungs = Number(arg("rungs", "7"));
  const seed = arg("seed", "100");
  const window = Number(arg("dispute-window-secs", "120"));
  const maxLive = Number(arg("max-live", String(MAX_LIVE_LADDERS)));
  if (!(expiresMins >= 6)) throw new Error("pm-AMM needs at least 5 minutes; use >= 6");
  if (expiresMins > 29 * 24 * 60) throw new Error("pm-AMM allows at most 30 days; use <= 29");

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
  if (expiresMins > 24 * 60) {
    // Long-dated: the market will close many times before expiry, so only the expiry
    // instant matters. It must sit comfortably inside an open session so prices are fresh.
    if (underlying !== "SOL" && !cmeOpenWithMargin(expiryMs, 60)) {
      console.log(
        `SKIP: ${new Date(expiryMs).toISOString()} is not at least 60 minutes inside an open CME session for ${underlying}.`,
      );
      return;
    }
  } else {
    const next = info.value.nextTransitionUtc ? Date.parse(info.value.nextTransitionUtc) : null;
    if (next !== null && next < expiryMs) {
      console.log(
        `SKIP: ${underlying} market state changes at ${info.value.nextTransitionUtc}, before the requested expiry.`,
      );
      return;
    }
  }

  // 1. Recycle: unwind expired positions first so their USDC can seed the next ladder.
  console.log("Reclaiming liquidity from expired markets...");
  const rec = await reclaimExpired(conn, lp, { log: (s) => console.log(`  ${s}`) });
  console.log(
    `  recovered $${rawToUsdc(rec.recoveredRaw)} from ${rec.marketsTouched} markets` +
      (rec.skipped.length ? `, ${rec.skipped.length} skipped` : ""),
  );

  // 2. Keep at most MAX_LIVE_LADDERS ladders live at once (a ladder = one underlying + expiry).
  const nowSec = Math.floor(Date.now() / 1000);
  const allRules = await listMarketRules(conn);
  const live = new Set(
    allRules.filter((r) => r.expiryTs > nowSec).map((r) => `${r.underlying}@${r.expiryTs}`),
  );
  if (live.size >= maxLive) {
    console.log(`SKIP: ${live.size} ladders are already live (maximum ${maxLive}).`);
    return;
  }
  const dup = allRules.some(
    (r) =>
      r.underlying === underlying &&
      Math.abs(r.expiryTs - expiryMs / 1000) < 3600 &&
      r.expiryTs > nowSec,
  );
  if (dup) {
    console.log(`SKIP: a live ${underlying} ladder already expires within an hour of that time.`);
    return;
  }

  // 3. Funds. SOL pays market rent and cannot be minted here, so refuse early instead of
  //    failing halfway through a ladder.
  const needSol = rungs * 40_000_000 + 60_000_000;
  const haveSol =
    (await conn.getBalance(lp.publicKey)) + (await conn.getBalance(settlerAuthorityPda()));
  if (haveSol < needSol) {
    console.log(
      `SKIP: need about ${(needSol / 1e9).toFixed(2)} SOL for rent across the liquidity wallet and the authority PDA, have ${(haveSol / 1e9).toFixed(2)}. Top up devnet SOL.`,
    );
    return;
  }
  const need = usdcToRaw(seed) * BigInt(rungs);
  let have = await usdcBalance(conn, lp.publicKey);
  if (have < need) {
    console.log(
      `Liquidity wallet has $${rawToUsdc(have)}, needs $${rawToUsdc(need)}. Asking the official pm-AMM faucet once...`,
    );
    const f = await requestFaucet(lp.publicKey.toBase58());
    console.log(
      f.ok
        ? `  faucet paid ${f.amount} mock USDC`
        : `  faucet declined: ${f.message}${f.rateLimited ? " (rate limited)" : ""}`,
    );
    have = await usdcBalance(conn, lp.publicKey);
  }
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
  // Tell the workflow a ladder was created so it can start a settlement watcher.
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `created=true\nexpires_in_mins=${Math.round(expiresMins)}\n`,
    );
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
