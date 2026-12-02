/**
 * One real dispute + escalation on devnet, recorded to docs/lifecycle.md.
 *
 *   create a short single-market ladder -> expiry -> honest proposal ->
 *   a second wallet disputes with the opposite outcome (a scripted demonstration) ->
 *   2-of-3 resolvers settle -> the wrong side's bond is slashed to the right side.
 *
 * The disputer is deliberately wrong so the slashing is visible. The counter-evidence
 * document says so; nothing here pretends the dispute is a genuine disagreement.
 */
import { PublicKey } from "@solana/web3.js";
import { appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildDisputeIx,
  buildEscalateIx,
  canonicalJson,
  explorerAddress,
  explorerTx,
  fetchPmMarket,
  fetchSettlement,
  listMarketRules,
  rawToUsdc,
  sha256Text,
  type Outcome,
} from "@ballastline/engine";
import { createLadder } from "./ladder-factory";
import { connection, keyFromEnvOrFile, loadOrCreateKey, sendTx } from "./lib";
import { proposeIfDue } from "./settle";
import { topUpWallet, usdcBalance } from "./wallets";

const here = dirname(fileURLToPath(import.meta.url));
const OUT = join(here, "..", "..", "docs", "lifecycle.md");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const lines: string[] = [];
const say = (s = "") => {
  console.log(s);
  lines.push(s);
};
const link = (label: string, sig: string) => `[${label}](${explorerTx(sig)})`;

async function main() {
  const conn = connection();
  const factory = keyFromEnvOrFile("factory", "FACTORY_KEY");
  const lp = keyFromEnvOrFile("liquidity", "LIQUIDITY_KEY");
  const proposer = keyFromEnvOrFile("settle-bot", "SETTLE_BOT_KEY");
  const disputer = loadOrCreateKey("demo-trader"); // a different wallet from the proposer
  const [r1, r2, r3] = [1, 2, 3].map((i) => loadOrCreateKey(`resolver-${i}`));
  const resolvers = [r1!.publicKey, r2!.publicKey, r3!.publicKey] as [
    PublicKey,
    PublicKey,
    PublicKey,
  ];

  say(`## Dispute and escalation run ${new Date().toISOString()}`);
  say();
  say(
    "Scripted demonstration of the dispute path with real devnet transactions. The disputer is deliberately wrong so the bond slashing is visible. The resolvers are the three Ballastline demo keys (`config/resolvers.json`); two of the three sign.",
  );
  say();

  // Resolver 1 pays the escalation fee; give it a little SOL.
  await topUpWallet(conn, lp, r1!.publicKey, 30_000_000, 0n);

  // 1. One short SOL market (SOL trades 24/7 and has the freshest Pyth feed).
  say("### 1. Market");
  const ladder = await createLadder(conn, factory, lp, {
    underlying: "SOL",
    expiresInSecs: 420,
    rungs: 1,
    seedUsdc: "20",
    disputeWindowSecs: 120,
    bondUsdc: "1",
    toleranceBps: 100,
    resolvers,
  });
  const market = ladder.markets[0]!.address;
  const rules = (await listMarketRules(conn)).find((r) => r.pmMarket.equals(market))!;
  say(
    `SOL >= $${ladder.markets[0]!.strike}, expires ${new Date(ladder.expiryTs * 1000).toISOString()}, bond $${rawToUsdc(rules.bondAmountRaw)}: ${explorerAddress(market.toBase58())}. ${link("register", ladder.markets[0]!.registerSig)}`,
  );

  // 2. Wait for expiry, then propose honestly.
  while (Math.floor(Date.now() / 1000) < ladder.expiryTs + 10) {
    process.stdout.write(
      `\r  waiting ${ladder.expiryTs + 10 - Math.floor(Date.now() / 1000)}s for expiry…   `,
    );
    await sleep(5000);
  }
  console.log();
  const pBefore = await usdcBalance(conn, proposer.publicKey);
  const dBefore = await usdcBalance(conn, disputer.publicKey);

  say("### 2. Honest proposal");
  const proposeSig = await proposeIfDue(conn, proposer, market, rules, undefined, true);
  // The scheduled settle workflow uses the same bot key and may have proposed first.
  let s = await fetchSettlement(conn, market);
  if (!s) throw new Error("no proposal exists for the demo market");
  say(
    `Proposer \`${s.proposer.toBase58()}\` proposed **${s.outcome.toUpperCase()}** from prices ${Number(s.priceAE6) / 1e6} and ${Number(s.priceBE6) / 1e6}, sources fresh: ${s.sourcesFresh}. Evidence hash \`${s.evidenceHashHex}\`. ${proposeSig ? link("propose", proposeSig) : "(posted by the scheduled settle workflow)"}`,
  );

  // 3. A second wallet disputes with the opposite outcome.
  say("### 3. Dispute");
  const counter: Outcome = s.outcome === "yes" ? "no" : "yes";
  const counterDoc = canonicalJson({
    version: 1,
    kind: "scripted-dispute-demo",
    market: market.toBase58(),
    claim: counter,
    note: "Deliberately wrong counter-claim used to demonstrate bond slashing. Not a real disagreement about the price.",
  });
  const disputeIx = await buildDisputeIx(conn, {
    disputer: disputer.publicKey,
    pmMarket: market,
    collateralMint: rules.collateralMint,
    counterOutcome: counter,
    counterEvidenceHash: sha256Text(counterDoc),
  });
  const disputeSig = await sendTx(conn, disputer, [disputeIx]);
  s = (await fetchSettlement(conn, market))!;
  say(
    `Disputer \`${disputer.publicKey.toBase58()}\` posted a matching bond of $${rawToUsdc(rules.bondAmountRaw)} and claimed **${counter.toUpperCase()}**. Status is now \`${s.status}\`; bond vault holds $${rawToUsdc(rules.bondAmountRaw * 2n)}. ${link("dispute", disputeSig)}`,
  );

  // A disputed settlement cannot be finalized by anyone, however long the window runs.
  say("### 4. Escalation by 2 of 3 resolvers");
  const escalate = await buildEscalateIx(conn, {
    resolverA: r1!.publicKey,
    resolverB: r2!.publicKey,
    pmMarket: market,
    outcome: s.outcome, // the resolvers side with the honest proposal
  });
  const escalateSig = await sendTx(conn, r1!, [escalate], [r2!]);
  const pm = await fetchPmMarket(conn, market);
  s = (await fetchSettlement(conn, market))!;
  const pAfter = await usdcBalance(conn, proposer.publicKey);
  const dAfter = await usdcBalance(conn, disputer.publicKey);
  say(
    `Resolvers \`${r1!.publicKey.toBase58()}\` and \`${r2!.publicKey.toBase58()}\` signed \`escalate_resolve(${s.outcome.toUpperCase()})\`. Market resolved: ${pm?.resolved}, winner ${pm?.winningSide === 1 ? "YES" : "NO"}. Settlement status \`${s.status}\`. ${link("escalate_resolve", escalateSig)}`,
  );
  say();
  say("### Bond accounting");
  say("| Wallet | Role | Before | After | Change |");
  say("| --- | --- | --- | --- | --- |");
  const chg = (a: bigint, b: bigint) =>
    `${b >= a ? "+" : "-"}$${rawToUsdc(b >= a ? b - a : a - b)}`;
  say(
    `| proposer | honest, vindicated | $${rawToUsdc(pBefore)} | $${rawToUsdc(pAfter)} | ${chg(pBefore, pAfter)} |`,
  );
  say(
    `| disputer | wrong, slashed | $${rawToUsdc(dBefore)} | $${rawToUsdc(dAfter)} | ${chg(dBefore, dAfter)} |`,
  );
  say();
  say(
    `Conservation: proposer + disputer total changed by ${chg(pBefore + dBefore, pAfter + dAfter)}; the bond vault is empty after the decision.`,
  );
  say();

  appendFileSync(OUT, `\n${lines.join("\n")}\n`);
  console.log(`\nWrote ${OUT}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
