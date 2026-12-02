/**
 * One complete devnet flow, every step real:
 *   profile exposure -> build ladder -> quote -> buy protection ->
 *   market expires -> propose -> finalize -> claim.
 *
 *   BALLASTLINE_KEYS=<dir> tsx src/e2e.ts
 *
 * Writes the full record (addresses, signatures, numbers) to docs/lifecycle.md.
 */
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { Keypair, PublicKey, SystemProgram, type Connection } from "@solana/web3.js";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildBuyIx,
  buildClaimIx,
  buyerAtaIxs,
  describePlan,
  DEVNET_USDC_MINT,
  explorerAddress,
  explorerTx,
  feeAtaIxs,
  fetchPmMarket,
  fetchSettlement,
  listMarketRules,
  packTransactions,
  PhoenixClient,
  profileExposure,
  rawToUsdc,
  selectRungs,
  simulateBuyQuote,
  solveLadder,
  tokenBalance,
  usdcToRaw,
  type LadderRequest,
  type MarketRulesView,
  type PmMarketState,
  type Rung,
  type Ticket,
} from "@ballastline/engine";
import { createLadder } from "./ladder-factory";
import { connection, keyFromEnvOrFile, loadOrCreateKey, sendTx, sendVersioned, sol } from "./lib";
import { finalizeIfDue, proposeIfDue } from "./settle";

const here = dirname(fileURLToPath(import.meta.url));
const LIFECYCLE_MD = join(here, "..", "..", "docs", "lifecycle.md");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log: string[] = [];
const say = (s = "") => {
  console.log(s);
  log.push(s);
};
const link = (label: string, sig: string) => `[${label}](${explorerTx(sig)})`;

async function usdcOf(conn: Connection, owner: PublicKey): Promise<bigint> {
  return tokenBalance(conn, getAssociatedTokenAddressSync(DEVNET_USDC_MINT, owner, true));
}

async function fund(
  conn: Connection,
  from: Keypair,
  to: PublicKey,
  wantSolLamports: number,
  wantUsdcRaw: bigint,
) {
  const ixs = [];
  const solBal = await conn.getBalance(to);
  if (solBal < wantSolLamports) {
    ixs.push(
      SystemProgram.transfer({
        fromPubkey: from.publicKey,
        toPubkey: to,
        lamports: wantSolLamports - solBal,
      }),
    );
  }
  const have = await usdcOf(conn, to);
  if (have < wantUsdcRaw) {
    ixs.push(
      createAssociatedTokenAccountIdempotentInstruction(
        from.publicKey,
        getAssociatedTokenAddressSync(DEVNET_USDC_MINT, to, true),
        to,
        DEVNET_USDC_MINT,
      ),
      createTransferCheckedInstruction(
        getAssociatedTokenAddressSync(DEVNET_USDC_MINT, from.publicKey),
        DEVNET_USDC_MINT,
        getAssociatedTokenAddressSync(DEVNET_USDC_MINT, to, true),
        from.publicKey,
        wantUsdcRaw - have,
        6,
      ),
    );
  }
  if (ixs.length) await sendTx(conn, from, ixs);
}

/** The live GOLD ladder with the most funded rungs that still has time to trade. */
async function pickExistingLadder(conn: Connection) {
  const now = Math.floor(Date.now() / 1000);
  const groups = new Map<number, MarketRulesView[]>();
  for (const r of await listMarketRules(conn)) {
    if (r.underlying !== "GOLD" || r.expiryTs < now + 150) continue;
    groups.set(r.expiryTs, [...(groups.get(r.expiryTs) ?? []), r]);
  }
  let best: MarketRulesView[] = [];
  for (const g of groups.values()) {
    const funded: MarketRulesView[] = [];
    for (const r of g) {
      const st = await fetchPmMarket(conn, r.pmMarket);
      if (st && st.lZero > 0) funded.push(r);
    }
    if (funded.length > best.length) best = funded;
  }
  if (best.length < 4)
    throw new Error("No live ladder with at least four funded rungs; run without E2E_REUSE");
  const spot = (await new PhoenixClient().markPrice("GOLD")).value;
  return {
    spot,
    sigmaHorizon: 0,
    expiryTs: best[0]!.expiryTs,
    markets: best
      .map((r) => ({
        address: r.pmMarket,
        strike: Number(r.strikeE6) / 1e6,
        initialYesBps: 0,
        registerSig: "",
      }))
      .sort((a, b) => a.strike - b.strike),
  };
}

async function main() {
  const conn = connection();
  const deployer = keyFromEnvOrFile("deployer"); // also the liquidity provider
  const factory = keyFromEnvOrFile("factory");
  const bot = keyFromEnvOrFile("settle-bot");
  const trader = loadOrCreateKey("demo-trader");
  const resolvers = [1, 2, 3].map((i) => loadOrCreateKey(`resolver-${i}`).publicKey) as [
    PublicKey,
    PublicKey,
    PublicKey,
  ];
  const startedAt = new Date().toISOString();
  say(`## Run ${startedAt}`);
  say();
  say(
    `Wallets: trader \`${trader.publicKey.toBase58()}\`, proposer bot \`${bot.publicKey.toBase58()}\`, liquidity provider \`${deployer.publicKey.toBase58()}\`.`,
  );

  // 0. Fund the demo wallets from the deployer (devnet SOL and mock USDC only).
  await fund(conn, deployer, trader.publicKey, 150_000_000, usdcToRaw("60"));
  await fund(conn, deployer, bot.publicKey, 250_000_000, usdcToRaw("20"));
  const traderUsdcStart = await usdcOf(conn, trader.publicKey);

  // 1. Profile the exposure with a live price.
  const phoenix = new PhoenixClient();
  const spotQ = await phoenix.markPrice("GOLD");
  const exposure = profileExposure(
    { asset: "GOLD", quantity: 100, unit: "g", direction: "cost-rises", horizonDays: 10 / 1440 },
    spotQ.value,
  );
  say(`### 1. Exposure`);
  say(
    `100 g of gold = ${exposure.underlyingUnits.toFixed(4)} troy oz, worth $${exposure.notionalUsd.toFixed(2)} at the live price $${spotQ.value} (${spotQ.source}, read ${spotQ.fetchedAt}). Protecting against a price rise.`,
  );

  // 2. Build a short-dated ladder through the factory.
  say(`### 2. Ladder`);
  // E2E_REUSE=1 picks an already-created live ladder (saves devnet SOL and mock USDC).
  const ladder = process.env.E2E_REUSE
    ? await pickExistingLadder(conn)
    : await createLadder(conn, factory, deployer, {
        underlying: "GOLD",
        expiresInSecs: 600,
        rungs: 9,
        seedUsdc: "40",
        disputeWindowSecs: 90,
        bondUsdc: "1",
        toleranceBps: 100,
        resolvers,
      });
  say(
    `Expiry ${new Date(ladder.expiryTs * 1000).toISOString()}. Spot at creation $${ladder.spot}. Rungs: ${ladder.markets
      .map((m) => `${m.strike} (${explorerAddress(m.address.toBase58())})`)
      .join(", ")}`,
  );
  for (const m of ladder.markets)
    say(
      `- ${m.strike}: ${m.registerSig ? link("register", m.registerSig) : explorerAddress(m.address.toBase58())}`,
    );

  // 3. Quote and solve.
  say(`### 3. Quote`);
  const rulesAll = (await listMarketRules(conn)).filter(
    (r) => r.underlying === "GOLD" && r.expiryTs === ladder.expiryTs,
  );
  const states = new Map<string, PmMarketState>();
  const rungs: Rung[] = [];
  const now = Math.floor(Date.now() / 1000);
  for (const r of rulesAll) {
    const st = await fetchPmMarket(conn, r.pmMarket);
    if (!st) continue;
    states.set(r.pmMarket.toBase58(), st);
    const lEff = st.lZero * Math.sqrt(Math.max(st.endTs - now, 1));
    const p = (await import("@ballastline/engine")).yesPrice(st);
    rungs.push({
      strike: Number(r.strikeE6) / 1e6,
      marketId: r.pmMarket.toBase58(),
      reserves: { reserveYes: st.reserveYes, reserveNo: st.reserveNo, lEff },
      yesPrice: p,
    });
  }
  const spot = (await phoenix.markPrice("GOLD")).value;
  const req: LadderRequest = {
    units: exposure.underlyingUnits,
    protect: "rise",
    spot,
    rungs,
    mode: { kind: "coverage", fraction: 1 },
    maxRungs: 5,
    slippageBps: 300,
  };
  let plan = solveLadder(req);
  say(
    `Model plan: ${plan.tickets.length} tickets, max cost $${rawToUsdc(plan.maxCostRaw)}, max payout $${rawToUsdc(plan.maxPayoutRaw)}.`,
  );

  // Replace model numbers with exact on-chain simulation (the real quote).
  const refined: Ticket[] = [];
  say(`| Strike | Chance (market) | Model tokens | Chain tokens | Spend (USDC) |`);
  say(`| --- | --- | --- | --- | --- |`);
  for (const t of plan.tickets) {
    const st = states.get(t.marketId)!;
    let cost = t.costRaw;
    let sim;
    try {
      sim = await simulateBuyQuote(conn, st, t.side, cost, trader.publicKey);
    } catch (e) {
      say(
        `| ${t.strike} | ${(t.impliedChance * 100).toFixed(1)}% | skipped: the pool cannot fill this size (${e instanceof Error ? e.message.split(": ").pop()?.slice(0, 60) : e}) |  |  |`,
      );
      continue;
    }
    const model = t.payoffRaw;
    if (sim.tokensOutRaw < model) {
      // The chain gives a little less than the model: spend proportionally more.
      cost = (cost * model) / sim.tokensOutRaw + 1n;
      sim = await simulateBuyQuote(conn, st, t.side, cost, trader.publicKey);
    }
    const exact = sim.tokensOutRaw;
    say(
      `| ${t.strike} | ${(t.impliedChance * 100).toFixed(1)}% | ${rawToUsdc(model)} | ${rawToUsdc(exact)} | ${rawToUsdc(cost)} |`,
    );
    refined.push({
      ...t,
      costRaw: cost,
      payoffRaw: exact,
      minOutputRaw: (exact * BigInt(10_000 - req.slippageBps)) / 10_000n,
    });
  }
  const keptMarkets = new Set(refined.map((t) => t.marketId));
  plan = describePlan(
    req,
    selectRungs(
      rungs.filter((r) => keptMarkets.has(r.marketId)),
      "rise",
      spot,
      req.maxRungs,
    ),
    refined,
    1,
  );
  say();
  say(
    `**Max cost (fixed, includes 2% pm-AMM fee): $${rawToUsdc(plan.maxCostRaw)}**. Payout if every ticket pays: $${rawToUsdc(plan.maxPayoutRaw)}. Protection starts near $${plan.attachment.toFixed(2)}, tops out near $${plan.coveredTo.toFixed(2)}. Break-even strike: ${plan.breakEven ?? "none inside ladder"}.`,
  );
  for (const w of plan.warnings) say(`- ${w}`);

  // 4. Buy: one wallet signature set, as few transactions as fit.
  say(`### 4. Buy protection`);
  const { blockhash } = await conn.getLatestBlockhash();
  const groups = [];
  for (const t of plan.tickets) {
    const st = states.get(t.marketId)!;
    groups.push([
      ...buyerAtaIxs(trader.publicKey, trader.publicKey, st),
      ...feeAtaIxs(trader.publicKey, st),
      await buildBuyIx(conn, {
        signer: trader.publicKey,
        market: st,
        side: t.side,
        mode: "buy",
        amountInRaw: t.costRaw,
        minOutputRaw: t.minOutputRaw,
      }),
    ]);
  }
  const txs = packTransactions({ payer: trader.publicKey, blockhash, groups });
  say(`Packed into ${txs.length} versioned (v0) transactions.`);
  const buySigs: string[] = [];
  for (const tx of txs) {
    tx.sign([trader]);
    const sig = await sendVersioned(conn, tx);
    buySigs.push(sig);
    say(`- ${link("buy transaction", sig)}`);
  }
  const traderUsdcAfterBuy = await usdcOf(conn, trader.publicKey);
  const premium = traderUsdcStart - traderUsdcAfterBuy;
  say(
    `Premium actually paid: $${rawToUsdc(premium)} (quoted max cost $${rawToUsdc(plan.maxCostRaw)}).`,
  );

  // 5. Wait for expiry.
  say(`### 5. Expiry`);
  while (Math.floor(Date.now() / 1000) < ladder.expiryTs + 12) {
    const left = ladder.expiryTs + 12 - Math.floor(Date.now() / 1000);
    process.stdout.write(`\r  waiting ${left}s for expiry…   `);
    await sleep(5000);
  }
  console.log();

  // 6. Settle the markets the trader holds tickets in.
  say(`### 6. Propose`);
  const ticketRules: MarketRulesView[] = plan.tickets.map((t) =>
    rulesAll.find((r) => r.pmMarket.toBase58() === t.marketId)!,
  );
  const proposeSigs = new Map<string, string>();
  for (const r of ticketRules) {
    console.log(`Propose GOLD >= ${Number(r.strikeE6) / 1e6}`);
    const sig = await proposeIfDue(conn, bot, r.pmMarket, r);
    if (sig) {
      proposeSigs.set(r.pmMarket.toBase58(), sig);
      const s = await fetchSettlement(conn, r.pmMarket);
      say(
        `- ${Number(r.strikeE6) / 1e6}: ${s?.outcome.toUpperCase()} proposed, prices ${Number(s?.priceAE6) / 1e6} / ${Number(s?.priceBE6) / 1e6}, evidence hash \`${s?.evidenceHashHex}\` ${link("propose", sig)}`,
      );
    }
  }

  // 7. Wait out the dispute window, then finalize.
  say(`### 7. Finalize`);
  const lastProposal = Math.max(
    ...(await Promise.all(
      ticketRules.map(async (r) => (await fetchSettlement(conn, r.pmMarket))?.proposedAt ?? 0),
    )),
  );
  while (Math.floor(Date.now() / 1000) < lastProposal + 90 + 8) {
    const left = lastProposal + 98 - Math.floor(Date.now() / 1000);
    process.stdout.write(`\r  dispute window: ${left}s left…   `);
    await sleep(5000);
  }
  console.log();
  for (const r of ticketRules) {
    const sig = await finalizeIfDue(conn, bot, r.pmMarket, r);
    const pm = await fetchPmMarket(conn, r.pmMarket);
    say(
      `- ${Number(r.strikeE6) / 1e6}: resolved=${pm?.resolved} winner=${pm?.winningSide === 1 ? "YES" : pm?.winningSide === 2 ? "NO" : "?"} ${sig ? link("finalize", sig) : ""}`,
    );
  }

  // 8. Claim.
  say(`### 8. Claim`);
  let claimed = 0n;
  for (const t of plan.tickets) {
    const st = (await fetchPmMarket(conn, new PublicKey(t.marketId)))!;
    if (!st.resolved) continue;
    const winMint = st.winningSide === 1 ? st.yesMint : st.noMint;
    const bal = await tokenBalance(
      conn,
      getAssociatedTokenAddressSync(winMint, trader.publicKey, true),
    );
    if (bal === 0n) {
      say(`- ${t.strike}: ticket did not pay (price finished below the strike).`);
      continue;
    }
    const ix = await buildClaimIx(conn, { signer: trader.publicKey, market: st, amountRaw: bal });
    const sig = await sendTx(conn, trader, [ix]);
    claimed += bal;
    say(`- ${t.strike}: claimed $${rawToUsdc(bal)} ${link("claim", sig)}`);
  }
  const traderEnd = await usdcOf(conn, trader.publicKey);
  const paidOut = traderEnd - traderUsdcAfterBuy;
  // Hedge effectiveness: what the price move did to the exposure vs what the hedge returned.
  const firstSettlement = await fetchSettlement(conn, new PublicKey(plan.tickets[0]!.marketId));
  const refPrice = firstSettlement
    ? Number((firstSettlement.priceAE6 + firstSettlement.priceBE6) / 2n) / 1e6
    : spot;
  const exposureExtraCost = exposure.underlyingUnits * (refPrice - spot);
  const hedgeNet = Number(paidOut - premium) / 1e6;
  say();
  say(`### Result: hedge effectiveness`);
  say(
    `Price at quote time $${spot.toFixed(2)}; settlement reference price $${refPrice.toFixed(2)} (average of the two attested sources). ` +
      `Unhedged, ${exposure.underlyingUnits.toFixed(4)} oz would have ${exposureExtraCost >= 0 ? `cost $${exposureExtraCost.toFixed(2)} more` : `cost $${(-exposureExtraCost).toFixed(2)} less`}.`,
  );
  say(
    `Hedge: premium $${rawToUsdc(premium)}, paid out $${rawToUsdc(paidOut)}, so the tickets netted ${hedgeNet >= 0 ? "+" : "-"}$${Math.abs(hedgeNet).toFixed(2)}. ` +
      `Total effect of the price move after the hedge: ${-exposureExtraCost + hedgeNet >= 0 ? "+" : "-"}$${Math.abs(-exposureExtraCost + hedgeNet).toFixed(2)} versus ${-exposureExtraCost >= 0 ? "+" : "-"}$${Math.abs(exposureExtraCost).toFixed(2)} unhedged. ` +
      `The most the hedge could ever have cost was the premium, $${rawToUsdc(premium)}.`,
  );
  say(
    `Final spot $${(await phoenix.markPrice("GOLD")).value} (Phoenix mark, ${new Date().toISOString()}).`,
  );
  say(`Deployer SOL left: ${sol(await conn.getBalance(deployer.publicKey))}.`);
  say();

  mkdirSync(dirname(LIFECYCLE_MD), { recursive: true });
  appendFileSync(LIFECYCLE_MD, `${log.join("\n")}\n`);
  console.log(`\nWrote ${LIFECYCLE_MD}`);
  void claimed;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
