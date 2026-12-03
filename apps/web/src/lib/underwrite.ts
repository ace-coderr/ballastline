/**
 * Underwriter desk: the other side of every hedge. Underwriters put mock USDC into the pools
 * that hedgers buy from. This file reads what that side of the book looks like across a whole
 * ladder, how to deposit, and how to take the money back out.
 */
import type { Connection, PublicKey, VersionedTransaction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  buildClaimIx,
  buildClaimLpResidualsIx,
  buildDepositIx,
  buildRedeemPairIx,
  buildWithdrawLiquidityIx,
  buyerAtaIxs,
  fetchLpPosition,
  fetchPmMarket,
  lpPositionPda,
  packTransactions,
  poolValueUsd,
  tokenBalance,
  type LadderGroup,
  type LadderMarket,
} from "@ballastline/engine";
import { confirmSignature, HedgeError, type SigningWallet } from "./hedge";

export interface BookPoint {
  /** A final price inside one band of the ladder. */
  price: number;
  /** What the pools would hold, in USD, if the market ended at this price. */
  poolValueUsd: number;
  /** That minus what the pools are worth now. */
  changeUsd: number;
}

export interface PoolBook {
  /** What the pools are worth today (sum over the ladder). */
  markUsd: number;
  points: BookPoint[];
  /**
   * Straight-line sensitivity of pool value to the underlying price across the ladder's range,
   * in underlying units: +10 means the pools gain about as much as being long 10 units.
   */
  deltaUnits: number;
  lo: number;
  hi: number;
}

/**
 * What the pools of one ladder would be worth at each final price. When the market ends, a
 * pool holds YES tokens that pay 1 if price >= strike and NO tokens that pay 1 if below, so its
 * terminal value is its YES reserve for strikes at or below the final price and its NO reserve
 * for the rest. This uses the reserves as last recorded on chain, so it is an estimate.
 */
export function poolBook(group: LadderGroup): PoolBook | null {
  const ms = group.markets.filter((m) => m.funded);
  if (ms.length < 2) return null;
  const strikes = ms.map((m) => Number(m.rules.strikeE6) / 1e6);
  const valueAt = (s: number) =>
    ms.reduce((a, m, i) => a + (strikes[i]! <= s ? m.state.reserveYes : m.state.reserveNo), 0) /
    1e6;
  const markUsd = ms.reduce((a, m) => a + poolValueUsd(m.state), 0);
  const step = (strikes.at(-1)! - strikes[0]!) / (strikes.length - 1);
  const grid = [strikes[0]! - step / 2];
  for (let i = 0; i < strikes.length - 1; i++) grid.push((strikes[i]! + strikes[i + 1]!) / 2);
  grid.push(strikes.at(-1)! + step / 2);
  const points = grid.map((price) => {
    const v = valueAt(price);
    return { price, poolValueUsd: v, changeUsd: v - markUsd };
  });
  const lo = grid[0]!;
  const hi = grid.at(-1)!;
  return {
    markUsd,
    points,
    deltaUnits: (points.at(-1)!.poolValueUsd - points[0]!.poolValueUsd) / (hi - lo),
    lo,
    hi,
  };
}

async function signAndSend(
  conn: Connection,
  wallet: SigningWallet,
  txs: VersionedTransaction[],
  onProgress?: (m: string) => void,
): Promise<string[]> {
  const signed = wallet.signAllTransactions
    ? await wallet.signAllTransactions(txs)
    : wallet.signTransaction
      ? await Promise.all(txs.map((t) => wallet.signTransaction!(t)))
      : (() => {
          throw new HedgeError("This wallet cannot sign transactions.");
        })();
  const sigs: string[] = [];
  for (const [i, tx] of signed.entries()) {
    onProgress?.(`Sending transaction ${i + 1} of ${signed.length}…`);
    const sig = await conn.sendRawTransaction(tx.serialize(), { maxRetries: 3 });
    await confirmSignature(conn, sig);
    sigs.push(sig);
  }
  return sigs;
}

/** Put `amountRaw` mock USDC into one market's pool. */
export async function depositLiquidity(
  conn: Connection,
  wallet: SigningWallet,
  market: LadderMarket,
  amountRaw: bigint,
  onProgress?: (m: string) => void,
): Promise<string[]> {
  const ix = await buildDepositIx(conn, {
    signer: wallet.publicKey,
    market: market.state,
    amountRaw,
  });
  const { blockhash } = await conn.getLatestBlockhash();
  // A first deposit creates accounts and is compute-heavy.
  const txs = packTransactions({
    payer: wallet.publicKey,
    blockhash,
    groups: [[ix]],
    groupUnits: [1_300_000],
  });
  onProgress?.("Approve the deposit in your wallet.");
  return signAndSend(conn, wallet, txs, onProgress);
}

export interface LpStake {
  market: LadderMarket;
  shares: bigint;
  /** Deposited collateral, raw. */
  depositedRaw: bigint;
  state: "trading" | "ended" | "resolved";
}

/** The wallet's liquidity in any ladder market still live or ended in the last 7 days. */
export async function loadStakes(
  conn: Connection,
  wallet: PublicKey,
  groups: LadderGroup[],
): Promise<LpStake[]> {
  const markets = groups.flatMap((g) => g.markets).filter((m) => m.funded || m.state.resolved);
  const pdas = markets.map((m) => lpPositionPda(m.state.address, wallet));
  const exists: boolean[] = [];
  for (let i = 0; i < pdas.length; i += 100) {
    const infos = await conn.getMultipleAccountsInfo(pdas.slice(i, i + 100));
    infos.forEach((x) => exists.push(x !== null));
  }
  const now = Math.floor(Date.now() / 1000);
  const out: LpStake[] = [];
  for (const [i, m] of markets.entries()) {
    if (!exists[i]) continue;
    const p = await fetchLpPosition(conn, m.state.address, wallet);
    if (!p || p.shares === 0n) continue;
    out.push({
      market: m,
      shares: p.shares,
      depositedRaw: p.collateralDeposited,
      state: m.state.resolved ? "resolved" : m.rules.expiryTs > now ? "trading" : "ended",
    });
  }
  return out.sort((a, b) => b.market.rules.expiryTs - a.market.rules.expiryTs);
}

/**
 * Take liquidity back out. Before the market resolves the pool hands back YES and NO tokens;
 * after it resolves pm-AMM refuses a withdrawal but still hands over the stake through
 * claim_lp_residuals. Either way YES+NO pairs redeem 1:1 and a winning remainder is claimed.
 */
export async function unwindStake(
  conn: Connection,
  wallet: SigningWallet,
  stake: LpStake,
  onProgress?: (m: string) => void,
): Promise<string[]> {
  const me = wallet.publicKey;
  const st = (await fetchPmMarket(conn, stake.market.state.address)) ?? stake.market.state;
  const sigs: string[] = [];
  const first = st.resolved
    ? await buildClaimLpResidualsIx(conn, { signer: me, market: st })
    : await buildWithdrawLiquidityIx(conn, { signer: me, market: st, shares: stake.shares });
  let { blockhash } = await conn.getLatestBlockhash();
  onProgress?.("Approve step 1 of 2 in your wallet.");
  sigs.push(
    ...(await signAndSend(
      conn,
      wallet,
      packTransactions({
        payer: me,
        blockhash,
        groups: [[...buyerAtaIxs(me, me, st), first]],
        groupUnits: [900_000],
      }),
      onProgress,
    )),
  );

  const ata = (mint: PublicKey) => getAssociatedTokenAddressSync(mint, me, true);
  const yes = await tokenBalance(conn, ata(st.yesMint));
  const no = await tokenBalance(conn, ata(st.noMint));
  const pair = yes < no ? yes : no;
  const ixs = [];
  if (pair > 0n)
    ixs.push(await buildRedeemPairIx(conn, { signer: me, market: st, amountRaw: pair }));
  if (st.resolved) {
    const winMint = st.winningSide === 1 ? st.yesMint : st.noMint;
    // After the pairs are redeemed, only the unpaired winning tokens remain.
    const left = (await tokenBalance(conn, ata(winMint))) - pair;
    if (left > 0n) ixs.push(await buildClaimIx(conn, { signer: me, market: st, amountRaw: left }));
  }
  if (ixs.length > 0) {
    ({ blockhash } = await conn.getLatestBlockhash());
    onProgress?.("Approve step 2 of 2 in your wallet.");
    sigs.push(
      ...(await signAndSend(
        conn,
        wallet,
        packTransactions({
          payer: me,
          blockhash,
          groups: ixs.map((ix) => [ix]),
          groupUnits: ixs.map(() => 300_000),
        }),
        onProgress,
      )),
    );
  }
  return sigs;
}
