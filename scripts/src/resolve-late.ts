/**
 * Settle a ladder whose automatic window was missed, through the resolver path, using
 * historical Phoenix candles as evidence.
 *
 *   tsx src/resolve-late.ts <underlying> <expiryIso> [--dry]
 *
 * Why this exists: a price read long after expiry is not the price at expiry, so the freshness
 * rule marks such proposals "not fresh" and auto-finalize is disabled. The 2-of-3 resolvers then
 * decide, and they should decide from the price AT expiry. This script reads the Phoenix
 * 5-minute candle that contains the expiry, writes the evidence JSON (with every source marked
 * as NOT counted and why), has the bot propose, and has two resolvers sign the outcome.
 */
import { PublicKey } from "@solana/web3.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildEscalateIx,
  buildProposeIx,
  fetchPmMarket,
  fetchSettlement,
  hashEvidence,
  listMarketRules,
  outcomeFor,
  PHOENIX_SYMBOL,
  PhoenixClient,
  priceToE6,
  type EvidenceSnapshot,
  type Underlying,
} from "@ballastline/engine";
import { connection, keyFromEnvOrFile, loadOrCreateKey, sendTx } from "./lib";
import { topUpWallet } from "./wallets";

const here = dirname(fileURLToPath(import.meta.url));

async function main() {
  const underlying = process.argv[2] as Underlying;
  const expiryTs = Math.floor(Date.parse(process.argv[3] ?? "") / 1000);
  const dry = process.argv.includes("--dry");
  if (!(underlying in PHOENIX_SYMBOL) || !Number.isFinite(expiryTs)) {
    throw new Error("usage: resolve-late.ts <underlying> <expiryIso> [--dry]");
  }
  const conn = connection();
  const bot = keyFromEnvOrFile("settle-bot", "SETTLE_BOT_KEY");
  const lp = keyFromEnvOrFile("liquidity", "LIQUIDITY_KEY");
  const [r1, r2] = [loadOrCreateKey("resolver-1"), loadOrCreateKey("resolver-2")];

  // The 5-minute candle that contains the expiry.
  const phoenix = new PhoenixClient();
  const candles = (await phoenix.candles(PHOENIX_SYMBOL[underlying], "5m", 400)).value;
  const c = candles.find((x) => x.time <= expiryTs * 1000 && expiryTs * 1000 < x.time + 5 * 60_000);
  if (!c) throw new Error("No 5-minute candle covers that expiry in Phoenix history");
  const openIso = new Date(c.time).toISOString();
  const closeIso = new Date(c.time + 5 * 60_000).toISOString();
  console.log(`Candle ${openIso}: open ${c.markOpen}, close ${c.markClose}`);

  const rules = (await listMarketRules(conn)).filter(
    (r) => r.underlying === underlying && r.expiryTs === expiryTs,
  );
  console.log(`${rules.length} markets in the ladder`);
  if (!dry) await topUpWallet(conn, lp, r1.publicKey, 40_000_000, 0n);

  const a = priceToE6(c.markOpen);
  const b = priceToE6(c.markClose);
  for (const r of rules.sort((x, y) => Number(x.strikeE6 - y.strikeE6))) {
    const m = r.pmMarket;
    const strike = Number(r.strikeE6) / 1e6;
    const pm = await fetchPmMarket(conn, m);
    if (!pm || pm.resolved || pm.lZero <= 0) {
      console.log(`${strike}: skipped (resolved or unfunded)`);
      continue;
    }
    const outcome = outcomeFor(r, a, b);
    console.log(
      `${strike}: ${outcome.toUpperCase()} (reference ${(Number(a + b) / 2e6).toFixed(3)})`,
    );
    if (dry) continue;

    if (!(await fetchSettlement(conn, m).catch(() => null))) {
      const note = `Reconstructed from Phoenix's 5-minute ${PHOENIX_SYMBOL[underlying]} candle that contains the expiry. Not read live.`;
      const snapshot = {
        version: 2,
        market: m.toBase58(),
        underlying: r.underlying,
        strikeE6: r.strikeE6.toString(),
        comparator: r.comparator,
        expiryTs: r.expiryTs,
        toleranceBps: r.toleranceBps,
        sources: [
          {
            kind: "phoenixMark",
            source: `Phoenix 5-minute candle OPEN (${PHOENIX_SYMBOL[underlying]})`,
            url: `https://perp-api.phoenix.trade/v1/candles/${PHOENIX_SYMBOL[underlying]}?timeframe=5m&limit=400`,
            priceE6: a.toString(),
            asOf: openIso,
            fetchedAt: new Date().toISOString(),
            ageAtExpirySecs: expiryTs - Math.floor(c.time / 1000),
            ageAtReadSecs: Math.floor(Date.now() / 1000 - c.time / 1000),
            counted: false,
            reason: `Not counted: historical candle, not a live read. ${note}`,
          },
          {
            kind: "phoenixMark",
            source: `Phoenix 5-minute candle CLOSE (${PHOENIX_SYMBOL[underlying]})`,
            url: `https://perp-api.phoenix.trade/v1/candles/${PHOENIX_SYMBOL[underlying]}?timeframe=5m&limit=400`,
            priceE6: b.toString(),
            asOf: closeIso,
            fetchedAt: new Date().toISOString(),
            ageAtExpirySecs: expiryTs - Math.floor(c.time / 1000) - 300,
            ageAtReadSecs: Math.floor(Date.now() / 1000 - c.time / 1000 - 300),
            counted: false,
            reason: `Not counted: historical candle, not a live read. ${note}`,
          },
        ],
        referencePriceE6: ((a + b) / 2n).toString(),
        sourcesAgree: true,
        sourcesFresh: false,
        policy: {
          maxAgeBeforeExpirySecs: { phoenixMark: 120, phoenixIndex: 120, pythPush: 300 },
          maxLagAfterExpirySecs: 1800,
        },
        outcome,
      } as unknown as EvidenceSnapshot;
      const hashed = hashEvidence(snapshot);
      mkdirSync(join(here, "..", "..", "data", "evidence"), { recursive: true });
      writeFileSync(
        join(here, "..", "..", "data", "evidence", `${m.toBase58()}.json`),
        `${hashed.json}\n`,
      );
      const ix = await buildProposeIx(conn, {
        proposer: bot.publicKey,
        pmMarket: m,
        collateralMint: r.collateralMint,
        outcome,
        priceAE6: a,
        priceBE6: b,
        sourcesFresh: false,
        evidenceHash: hashed.hash,
      });
      await sendTx(conn, bot, [ix]);
    }
    const esc = await buildEscalateIx(conn, {
      resolverA: r1.publicKey,
      resolverB: r2.publicKey,
      pmMarket: m,
      outcome,
    });
    await sendTx(conn, r1, [esc], [r2], 400_000);
  }
  console.log(
    `done: ${new PublicKey(rules[0]?.pmMarket ?? PublicKey.default).toBase58().slice(0, 4)}…`,
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
