import { AnchorProvider, BN, Program } from "./anchor";
import type { Idl } from "@anchor-lang/core";
import {
  capitalPhi,
  estimateSwapOutput,
  i80f48ToNumber,
  phi,
  phiInv,
  poolValue,
  priceFromReserves,
} from "@pm-amm/sdk/math";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  ComputeBudgetProgram,
  Connection,
  PublicKey,
  SystemProgram,
  Transaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import pmAmmIdl from "../../../../idls/pm_amm.json";
import { PM_AMM_PROTOCOL_DAO, PM_AMM_PROGRAM_ID } from "./constants";
import { pmNoMint, pmVault, pmYesMint } from "./settler";

/** pm-AMM takes 2% of the USDC leg of every USDC <-> YES/NO swap. */
export const PM_AMM_FEE_BPS = 200;

export type TicketSide = "yes" | "no";

export interface PmMarketState {
  address: PublicKey;
  authority: PublicKey;
  collateralMint: PublicKey;
  yesMint: PublicKey;
  noMint: PublicKey;
  vault: PublicKey;
  name: string;
  startTs: number;
  endTs: number;
  lastAccrualTs: number;
  lZero: number;
  reserveYes: number;
  reserveNo: number;
  resolved: boolean;
  /** 0 = unresolved, 1 = YES won, 2 = NO won. */
  winningSide: number;
}

const readOnlyWallet = {
  publicKey: PublicKey.default,
  signTransaction: () => Promise.reject(new Error("read-only wallet")),
  signAllTransactions: () => Promise.reject(new Error("read-only wallet")),
};

export function pmAmmProgram(connection: Connection) {
  const provider = new AnchorProvider(connection, readOnlyWallet, { commitment: "confirmed" });
  return new Program(pmAmmIdl as Idl, provider);
}

const bnNum = (v: { toString(): string }) => Number(v.toString());

export async function fetchPmMarket(
  connection: Connection,
  address: PublicKey,
): Promise<PmMarketState | null> {
  const program = pmAmmProgram(connection);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const m: any = await (program.account as any).market.fetchNullable(address);
  return m ? toMarketState(address, m) : null;
}

/**
 * Many markets in as few RPC calls as possible (100 accounts per call). Public devnet RPC
 * rate-limits hard, and a ladder page needs every rung at once.
 */
export async function fetchPmMarkets(
  connection: Connection,
  addresses: PublicKey[],
): Promise<(PmMarketState | null)[]> {
  const coder = pmAmmProgram(connection).coder.accounts;
  const out: (PmMarketState | null)[] = [];
  for (let i = 0; i < addresses.length; i += 100) {
    const chunk = addresses.slice(i, i + 100);
    const infos = await connection.getMultipleAccountsInfo(chunk);
    infos.forEach((info, j) => {
      if (!info) return out.push(null);
      try {
        out.push(toMarketState(chunk[j]!, coder.decode("market", Buffer.from(info.data))));
      } catch {
        out.push(null);
      }
    });
  }
  return out;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toMarketState(address: PublicKey, m: any): PmMarketState {
  const nameBytes = Buffer.from(m.name as number[]);
  const nul = nameBytes.indexOf(0);
  return {
    address,
    authority: m.authority,
    collateralMint: m.collateralMint,
    yesMint: m.yesMint,
    noMint: m.noMint,
    vault: m.vault,
    name: nameBytes.subarray(0, nul < 0 ? nameBytes.length : nul).toString("utf8"),
    startTs: bnNum(m.startTs),
    endTs: bnNum(m.endTs),
    lastAccrualTs: bnNum(m.lastAccrualTs),
    lZero: i80f48ToNumber(m.lZero),
    reserveYes: i80f48ToNumber(m.reserveYes),
    reserveNo: i80f48ToNumber(m.reserveNo),
    resolved: m.resolved,
    winningSide: m.winningSide,
  };
}

/** Effective liquidity: L_eff = L0 * sqrt(seconds remaining). */
export function effectiveLiquidity(state: PmMarketState, nowSec: number): number {
  return state.lZero * Math.sqrt(Math.max(state.endTs - nowSec, 1));
}

/**
 * Current YES price as a probability. Reserves are frozen at the last accrual,
 * so the price uses L_eff at that moment (this is what pm-AMM's own app shows).
 */
export function yesPrice(state: PmMarketState): number {
  const l = state.lZero * Math.sqrt(Math.max(state.endTs - state.lastAccrualTs, 1));
  if (!(l > 0) || !(state.reserveYes > 0 || state.reserveNo > 0)) return 0.5;
  return Math.min(0.999, Math.max(0.001, priceFromReserves(state.reserveYes, state.reserveNo, l)));
}

/**
 * Approximate USDC value held in the pool's curve right now (the liquidity traders can
 * actually trade against), from pm-AMM's pool-value formula V = L_eff * phi(Phi^-1(p)).
 * Display only.
 */
export function poolValueUsd(state: PmMarketState): number {
  if (!(state.lZero > 0)) return 0;
  const l = state.lZero * Math.sqrt(Math.max(state.endTs - state.lastAccrualTs, 1));
  return poolValue(yesPrice(state), l) / 1e6;
}

/**
 * Float estimate of tokens received for `amountInRaw` USDC (fee included).
 * Estimate only: the exact figure comes from `simulateBuyQuote`. Used inside
 * the solver where thousands of evaluations are needed.
 */
export function estimateBuyTokens(
  reserves: { reserveYes: number; reserveNo: number; lEff: number },
  side: TicketSide,
  amountInRaw: number,
): number {
  const netIn = Math.floor((amountInRaw * (10_000 - PM_AMM_FEE_BPS)) / 10_000);
  if (netIn <= 0) return 0;
  const est = estimateSwapOutput(
    reserves.reserveYes,
    reserves.reserveNo,
    reserves.lEff,
    netIn,
    side,
  );
  return Math.max(0, Math.floor(est.output));
}

/** Test/support helper: reserves that put the pool exactly at YES price `p`. */
export function reservesForPrice(p: number, lEff: number) {
  const u = phiInv(p);
  const y = lEff * (u * capitalPhi(u) + phi(u));
  const x = y - lEff * u;
  return { reserveYes: x, reserveNo: y, lEff };
}

// --- Instruction building -----------------------------------------------------

export interface SwapParams {
  signer: PublicKey;
  market: PmMarketState;
  side: TicketSide;
  mode: "buy";
  amountInRaw: bigint;
  minOutputRaw: bigint;
}

type MethodMap = Record<
  string,
  (...a: unknown[]) => {
    accountsPartial: (a: object) => { instruction: () => Promise<TransactionInstruction> };
  }
>;

/** Idempotent token accounts a buyer needs for one market (USDC, YES, NO). */
export function buyerAtaIxs(
  payer: PublicKey,
  owner: PublicKey,
  market: PmMarketState,
): TransactionInstruction[] {
  const mk = (mint: PublicKey) =>
    createAssociatedTokenAccountIdempotentInstruction(
      payer,
      getAssociatedTokenAddressSync(mint, owner, true),
      owner,
      mint,
    );
  return [mk(market.collateralMint), mk(market.yesMint), mk(market.noMint)];
}

/** Fee-recipient accounts pm-AMM needs on every swap (created idempotently). */
export function feeAtaIxs(payer: PublicKey, market: PmMarketState): TransactionInstruction[] {
  return [
    createAssociatedTokenAccountIdempotentInstruction(
      payer,
      getAssociatedTokenAddressSync(market.collateralMint, PM_AMM_PROTOCOL_DAO, true),
      PM_AMM_PROTOCOL_DAO,
      market.collateralMint,
    ),
    createAssociatedTokenAccountIdempotentInstruction(
      payer,
      getAssociatedTokenAddressSync(market.collateralMint, market.authority, true),
      market.authority,
      market.collateralMint,
    ),
  ];
}

export async function buildBuyIx(
  connection: Connection,
  p: SwapParams,
): Promise<TransactionInstruction> {
  const program = pmAmmProgram(connection);
  const methods = program.methods as unknown as MethodMap;
  const { market } = p;
  const ata = (mint: PublicKey, owner: PublicKey) =>
    getAssociatedTokenAddressSync(mint, owner, true);
  const direction = p.side === "yes" ? { usdcToYes: {} } : { usdcToNo: {} };
  return methods.swap!(
    direction,
    new BN(p.amountInRaw.toString()),
    new BN(p.minOutputRaw.toString()),
  )
    .accountsPartial({
      signer: p.signer,
      market: market.address,
      collateralMint: market.collateralMint,
      yesMint: pmYesMint(market.address),
      noMint: pmNoMint(market.address),
      vault: pmVault(market.address),
      userCollateral: ata(market.collateralMint, p.signer),
      userYes: ata(market.yesMint, p.signer),
      userNo: ata(market.noMint, p.signer),
      daoUsdc: ata(market.collateralMint, PM_AMM_PROTOCOL_DAO),
      creatorUsdc: ata(market.collateralMint, market.authority),
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .instruction();
}

/**
 * Exact quote: simulate the real swap on chain and read the token balance
 * change. `quoter` must hold at least `amountInRaw` of the collateral mint;
 * it never signs (simulation runs with signature verification off).
 * Throws with the on-chain error when the simulation is rejected (e.g. quoter has no funds).
 */
export async function simulateBuyQuote(
  connection: Connection,
  market: PmMarketState,
  side: TicketSide,
  amountInRaw: bigint,
  quoter: PublicKey,
): Promise<{ tokensOutRaw: bigint; logs: string[]; unitsConsumed: number }> {
  const outMint = side === "yes" ? market.yesMint : market.noMint;
  const outAta = getAssociatedTokenAddressSync(outMint, quoter, true);
  const pre = await tokenBalance(connection, outAta);
  const ix = await buildBuyIx(connection, {
    signer: quoter,
    market,
    side,
    mode: "buy",
    amountInRaw,
    minOutputRaw: 0n,
  });
  const tx = new Transaction().add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }),
    ...buyerAtaIxs(quoter, quoter, market),
    ...feeAtaIxs(quoter, market),
    ix,
  );
  tx.feePayer = quoter;
  // Public RPCs sometimes drop a simulation under load: retry before giving up.
  let lastProblem = "no data returned";
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 700 * attempt));
    try {
      tx.recentBlockhash = (await connection.getLatestBlockhash()).blockhash;
      const sim = await connection.simulateTransaction(tx, undefined, [outAta]);
      if (sim.value.err) {
        lastProblem = `${JSON.stringify(sim.value.err)}: ${(sim.value.logs ?? []).slice(-4).join(" | ")}`;
        // A real on-chain rejection (not enough funds, market expired) will not improve on retry.
        if (!/blockhash/i.test(lastProblem)) break;
        continue;
      }
      const data = sim.value.accounts?.[0]?.data as unknown as [string, string] | undefined;
      if (!data) continue;
      const post = Buffer.from(data[0], "base64").readBigUInt64LE(64);
      return {
        tokensOutRaw: post - pre,
        logs: sim.value.logs ?? [],
        unitsConsumed: sim.value.unitsConsumed ?? 0,
      };
    } catch (e) {
      lastProblem = e instanceof Error ? e.message : String(e);
    }
  }
  throw new Error(`Quote simulation failed for ${market.name}: ${lastProblem}`);
}

export async function tokenBalance(connection: Connection, account: PublicKey): Promise<bigint> {
  const info = await connection.getAccountInfo(account);
  if (!info || info.data.length < 72) return 0n;
  return Buffer.from(info.data).readBigUInt64LE(64);
}

export const PM_AMM_IDL = pmAmmIdl;
export { PM_AMM_PROGRAM_ID };

// --- Liquidity and claims -----------------------------------------------------

export function lpPositionPda(market: PublicKey, owner: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [new TextEncoder().encode("lp"), market.toBuffer(), owner.toBuffer()],
    PM_AMM_PROGRAM_ID,
  )[0];
}

export async function buildDepositIx(
  connection: Connection,
  p: { signer: PublicKey; market: PmMarketState; amountRaw: bigint },
): Promise<TransactionInstruction> {
  const methods = pmAmmProgram(connection).methods as unknown as MethodMap;
  const { market } = p;
  return methods.depositLiquidity!(new BN(p.amountRaw.toString()))
    .accountsPartial({
      signer: p.signer,
      market: market.address,
      collateralMint: market.collateralMint,
      vault: pmVault(market.address),
      userCollateral: getAssociatedTokenAddressSync(market.collateralMint, p.signer, true),
      lpPosition: lpPositionPda(market.address, p.signer),
      systemProgram: SystemProgram.programId,
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .instruction();
}

/** Burn winning (and losing) tokens after resolution; each winning token pays 1 USDC. */
export async function buildClaimIx(
  connection: Connection,
  p: { signer: PublicKey; market: PmMarketState; amountRaw: bigint },
): Promise<TransactionInstruction> {
  const methods = pmAmmProgram(connection).methods as unknown as MethodMap;
  const { market } = p;
  const ata = (mint: PublicKey) => getAssociatedTokenAddressSync(mint, p.signer, true);
  return methods.claimWinnings!(new BN(p.amountRaw.toString()))
    .accountsPartial({
      signer: p.signer,
      market: market.address,
      collateralMint: market.collateralMint,
      yesMint: pmYesMint(market.address),
      noMint: pmNoMint(market.address),
      vault: pmVault(market.address),
      userYes: ata(market.yesMint),
      userNo: ata(market.noMint),
      userCollateral: ata(market.collateralMint),
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .instruction();
}
