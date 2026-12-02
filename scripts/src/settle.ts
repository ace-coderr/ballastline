/**
 * Settlement proposer / finalizer. Idempotent: safe to run on a schedule.
 *
 *   tsx src/settle.ts            # act on every due market
 *   tsx src/settle.ts <market>   # only one market
 *
 * Propose: after expiry, collect two source prices, hash the evidence JSON and
 * post the proposal with a bond. Finalize: after an undisputed window.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PublicKey, type Connection, type Keypair } from "@solana/web3.js";
import {
  buildFinalizeIx,
  buildProposeIx,
  collectEvidence,
  fetchMarketRules,
  fetchPmMarket,
  fetchSettlement,
  listMarketRules,
  MAX_AUTO_PROPOSE_AGE_SECS,
  PhoenixClient,
  type MarketRulesView,
} from "@ballastline/engine";
import { connection, keyFromEnvOrFile, sendTx } from "./lib";
import { usdcBalance } from "./wallets";

const here = dirname(fileURLToPath(import.meta.url));
export const EVIDENCE_DIR = join(here, "..", "..", "data", "evidence");

export async function proposeIfDue(
  conn: Connection,
  bot: Keypair,
  market: PublicKey,
  rules: MarketRulesView,
  now = Math.floor(Date.now() / 1000),
  force = false,
): Promise<string | null> {
  if (now < rules.expiryTs) return null;
  // A price read long after expiry is not the price at expiry. Leave such markets for a
  // deliberate manual proposal (or the resolver set) rather than settling them blindly.
  if (!force && now - rules.expiryTs > MAX_AUTO_PROPOSE_AGE_SECS) {
    console.log("  too long past expiry for an automatic proposal; needs manual handling");
    return null;
  }
  const pm = await fetchPmMarket(conn, market);
  if (!pm || pm.resolved) return null;
  // Markets that never received liquidity cannot have traders; do not spend bonds on them.
  if (pm.lZero <= 0) return null;
  if (await fetchSettlement(conn, market)) return null;
  const bondRaw = rules.bondAmountRaw;
  const have = await usdcBalance(conn, bot.publicKey);
  if (have < bondRaw) {
    console.log(`  cannot propose: bot has ${have} raw USDC, bond is ${bondRaw}`);
    return null;
  }

  const ev = await collectEvidence({ conn, phoenix: new PhoenixClient(), market, rules });
  for (const w of ev.warnings) console.log(`  warning: ${w}`);
  console.log(
    `  evidence: A=${Number(ev.priceAE6) / 1e6} B=${Number(ev.priceBE6) / 1e6} -> ${ev.outcome.toUpperCase()}` +
      ` (agree=${ev.sourcesAgree}, fresh=${ev.sourcesFresh}) hash ${ev.hashed.hashHex.slice(0, 16)}…`,
  );
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  writeFileSync(join(EVIDENCE_DIR, `${market.toBase58()}.json`), `${ev.hashed.json}\n`);

  const ix = await buildProposeIx(conn, {
    proposer: bot.publicKey,
    pmMarket: market,
    collateralMint: rules.collateralMint,
    outcome: ev.outcome,
    priceAE6: ev.priceAE6,
    priceBE6: ev.priceBE6,
    sourcesFresh: ev.sourcesFresh,
    evidenceHash: ev.hashed.hash,
  });
  return sendTx(conn, bot, [ix]);
}

export async function finalizeIfDue(
  conn: Connection,
  caller: Keypair,
  market: PublicKey,
  rules: MarketRulesView,
  now = Math.floor(Date.now() / 1000),
): Promise<string | null> {
  const s = await fetchSettlement(conn, market);
  if (!s || s.status !== "proposed" || !s.sourcesAgree || !s.sourcesFresh) return null;
  if (now < s.proposedAt + rules.disputeWindowSecs) return null;
  const ix = await buildFinalizeIx(conn, { caller: caller.publicKey, pmMarket: market });
  return sendTx(conn, caller, [ix]);
}

/** One pass over every recent market. Returns how many proposals and finalizes it made. */
async function pass(only: string | undefined): Promise<{ proposed: number; finalized: number }> {
  const conn = connection();
  const bot = keyFromEnvOrFile("settle-bot", "SETTLE_BOT_KEY");
  const all = only
    ? [await fetchMarketRules(conn, new PublicKey(only))].filter(
        (r): r is MarketRulesView => r !== null,
      )
    : await listMarketRules(conn);
  // Only markets that expired within the last day can still need a proposal or finalize.
  const horizon = Math.floor(Date.now() / 1000) - 24 * 3600;
  const candidates = only ? all : all.filter((r) => r.expiryTs > horizon);
  console.log(`${all.length} market(s) registered, ${candidates.length} recent`);
  let proposed = 0;
  let finalized = 0;
  for (const rules of candidates) {
    const m = rules.pmMarket;
    try {
      const p = await proposeIfDue(conn, bot, m, rules);
      if (p) {
        proposed++;
        console.log(
          `${rules.underlying} >= ${Number(rules.strikeE6) / 1e6} ${m.toBase58()}: proposed`,
        );
      }
      const f = await finalizeIfDue(conn, bot, m, rules);
      if (f) {
        finalized++;
        console.log(
          `${rules.underlying} >= ${Number(rules.strikeE6) / 1e6} ${m.toBase58()}: finalized`,
        );
      }
    } catch (e) {
      console.log(
        `${m.toBase58()}: skipped: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`,
      );
    }
  }
  return { proposed, finalized };
}

/**
 * Usage: settle.ts [market] [--watch-mins N]
 * With --watch-mins the script keeps checking every 45 seconds for N minutes. GitHub's cron
 * can lag or skip runs, so each factory run starts a watcher that lasts as long as its ladder.
 */
async function main() {
  const args = process.argv.slice(2);
  const wi = args.indexOf("--watch-mins");
  const watchMins = wi >= 0 ? Number(args[wi + 1]) : 0;
  const only = args.find((a, i) => !a.startsWith("--") && i !== wi + 1);
  const deadline = Date.now() + watchMins * 60_000;
  for (;;) {
    const r = await pass(only);
    if (r.proposed > 0 && process.env.PUBLISH_EVIDENCE === "1") {
      // Publish evidence as soon as it exists, not only when the watcher ends.
      try {
        execFileSync("bash", [join(here, "..", "publish-evidence.sh")], { stdio: "inherit" });
      } catch (e) {
        console.log(`evidence publish failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (Date.now() + 45_000 >= deadline) break;
    await new Promise((res) => setTimeout(res, 45_000));
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
