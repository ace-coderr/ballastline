/**
 * Market factory: create a strike ladder on the pm-AMM through the settler and
 * seed each market with liquidity. Strikes and opening odds come from live
 * Phoenix prices and realised volatility, never hard-coded numbers.
 */
import { capitalPhi } from "@pm-amm/sdk/math";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { Keypair, PublicKey, SystemProgram, type Connection } from "@solana/web3.js";
import {
  buildDepositIx,
  buildRegisterMarketIx,
  DEVNET_USDC_MINT,
  fetchPmMarket,
  PHOENIX_SYMBOL,
  PhoenixClient,
  pmMarketPda,
  settlerAuthorityPda,
  usdcToRaw,
  type SourceKind,
  type Underlying,
} from "@ballastline/engine";
import { sendTx } from "./lib";

export interface LadderSpec {
  underlying: Underlying;
  /** Seconds from now until expiry (pm-AMM minimum is 300). */
  expiresInSecs: number;
  /** Number of rungs, centred on spot. */
  rungs: number;
  /** Liquidity per market, in whole mock USDC. */
  seedUsdc: string;
  disputeWindowSecs: number;
  bondUsdc: string;
  toleranceBps: number;
  resolvers: [PublicKey, PublicKey, PublicKey];
}

export interface LadderResult {
  spot: number;
  sigmaHorizon: number;
  markets: { address: PublicKey; strike: number; initialYesBps: number; registerSig: string }[];
  expiryTs: number;
}

const NICE = [
  0.01, 0.02, 0.025, 0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 2.5, 5, 10, 20, 25, 50, 100, 200, 250, 500,
  1000,
];
/** The "nice" step closest to x on a log scale, so the grid is neither too wide nor too fine. */
const niceStep = (x: number) =>
  NICE.reduce((best, n) => (Math.abs(Math.log(n / x)) < Math.abs(Math.log(best / x)) ? n : best));

/** Hourly log-return standard deviation from real Phoenix 1h mark candles. */
export async function realizedHourlyVol(phoenix: PhoenixClient, symbol: string): Promise<number> {
  const { value: candles } = await phoenix.candles(symbol, "1h", 500);
  const rets: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    rets.push(Math.log(candles[i]!.markClose / candles[i - 1]!.markClose));
  }
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (rets.length - 1);
  return Math.sqrt(variance);
}

const sourcesFor = (u: Underlying): SourceKind[] =>
  u === "GOLD" || u === "SOL" ? ["phoenixMark", "pythPush"] : ["phoenixMark", "phoenixIndex"];

export async function createLadder(
  conn: Connection,
  factory: Keypair,
  lp: Keypair,
  spec: LadderSpec,
): Promise<LadderResult> {
  const phoenix = new PhoenixClient();
  const symbol = PHOENIX_SYMBOL[spec.underlying];
  const spot = (await phoenix.markPrice(symbol)).value;
  const sigmaH = await realizedHourlyVol(phoenix, symbol);
  const sigmaT = sigmaH * Math.sqrt(spec.expiresInSecs / 3600);
  const step = niceStep(spot * sigmaT * 0.5);

  // Strikes centred on spot, spaced by `step` (rounded to a nice number).
  const centre = Math.round(spot / step) * step;
  const half = Math.floor(spec.rungs / 2);
  const strikes = Array.from(
    { length: spec.rungs },
    (_, i) => +(centre + (i - half) * step).toFixed(6),
  );

  const expiryTs = Math.floor(Date.now() / 1000) + spec.expiresInSecs;
  const authority = settlerAuthorityPda();
  console.log(
    `Ladder ${spec.underlying}: spot ${spot}, hourly vol ${(sigmaH * 100).toFixed(3)}%, ` +
      `horizon sigma ${(sigmaT * 100).toFixed(3)}% (${(spot * sigmaT).toFixed(4)} USD), step ${step}`,
  );

  // The settler PDA pays pm-AMM rent for every market (about 0.035 SOL each, mostly
  // Metaplex metadata). Top it up from the liquidity provider before starting.
  const needLamports = Math.ceil(spec.rungs * 40_000_000 + 20_000_000);
  const have = await conn.getBalance(authority);
  if (have < needLamports) {
    await sendTx(conn, lp, [
      SystemProgram.transfer({
        fromPubkey: lp.publicKey,
        toPubkey: authority,
        lamports: needLamports - have,
      }),
    ]);
  }

  // The PDA needs a USDC token account before anyone can trade (creator fee).
  await sendTx(conn, factory, [
    createAssociatedTokenAccountIdempotentInstruction(
      factory.publicKey,
      getAssociatedTokenAddressSync(DEVNET_USDC_MINT, authority, true),
      authority,
      DEVNET_USDC_MINT,
    ),
  ]);

  const out: LadderResult["markets"] = [];
  for (let i = 0; i < strikes.length; i++) {
    const strike = strikes[i]!;
    // P(price >= strike) under a zero-drift lognormal with the realised vol.
    const p = 1 - capitalPhi(Math.log(strike / spot) / sigmaT);
    const bps = Math.min(9800, Math.max(200, Math.round(p * 10_000)));
    const marketId = BigInt(Date.now()) * 16n + BigInt(i);
    const market = pmMarketPda(marketId);
    const ix = await buildRegisterMarketIx(conn, {
      marketId,
      endTs: expiryTs,
      name: `${spec.underlying}>=${strike} ${new Date(expiryTs * 1000).toISOString().slice(5, 16)}Z`,
      initialPriceBps: bps,
      underlying: spec.underlying,
      strikeE6: BigInt(Math.round(strike * 1e6)),
      comparator: "above",
      sources: sourcesFor(spec.underlying),
      toleranceBps: spec.toleranceBps,
      disputeWindowSecs: spec.disputeWindowSecs,
      bondAmountRaw: usdcToRaw(spec.bondUsdc),
      resolverSet: spec.resolvers,
      collateralMint: DEVNET_USDC_MINT,
      creator: factory.publicKey,
    });
    console.log(`Register ${spec.underlying}>=${strike} (opening YES ${(bps / 100).toFixed(1)}%)`);
    const registerSig = await sendTx(conn, factory, [ix], [], 1_000_000);

    const state = await fetchPmMarket(conn, market);
    if (!state) throw new Error("market missing right after registration");
    const dep = await buildDepositIx(conn, {
      signer: lp.publicKey,
      market: state,
      amountRaw: usdcToRaw(spec.seedUsdc),
    });
    // The first deposit runs pm-AMM's curve maths and needs the full compute budget.
    await sendTx(conn, lp, [dep], [], 1_400_000);
    out.push({ address: market, strike, initialYesBps: bps, registerSig });
  }
  return { spot, sigmaHorizon: sigmaT, markets: out, expiryTs };
}
