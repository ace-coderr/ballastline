/** Liquidity-provider unwinding: withdraw shares, claim residuals, redeem YES+NO pairs. */
import { BN } from "./anchor";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import type { Connection, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { lpPositionPda, pmAmmProgram, type PmMarketState } from "./pmamm";
import { pmNoMint, pmVault, pmYesMint } from "./settler";

type MethodMap = Record<
  string,
  (...a: unknown[]) => {
    accountsPartial: (a: object) => { instruction: () => Promise<TransactionInstruction> };
  }
>;

const methodsOf = (conn: Connection) => pmAmmProgram(conn).methods as unknown as MethodMap;
const ataOf = (mint: PublicKey, owner: PublicKey) =>
  getAssociatedTokenAddressSync(mint, owner, true);

export interface LpPositionView {
  shares: bigint;
  collateralDeposited: bigint;
}

export async function fetchLpPosition(
  connection: Connection,
  market: PublicKey,
  owner: PublicKey,
): Promise<LpPositionView | null> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const p: any = await (pmAmmProgram(connection).account as any).lpPosition.fetchNullable(
    lpPositionPda(market, owner),
  );
  if (!p) return null;
  return {
    shares: BigInt(p.shares.toString()),
    collateralDeposited: BigInt(p.collateralDeposited.toString()),
  };
}

export async function buildWithdrawLiquidityIx(
  connection: Connection,
  p: { signer: PublicKey; market: PmMarketState; shares: bigint },
): Promise<TransactionInstruction> {
  const { market } = p;
  return methodsOf(connection).withdrawLiquidity!(new BN(p.shares.toString()))
    .accountsPartial({
      signer: p.signer,
      market: market.address,
      collateralMint: market.collateralMint,
      yesMint: pmYesMint(market.address),
      noMint: pmNoMint(market.address),
      lpPosition: lpPositionPda(market.address, p.signer),
      userYes: ataOf(market.yesMint, p.signer),
      userNo: ataOf(market.noMint, p.signer),
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .instruction();
}

/** Burn equal YES and NO to receive USDC 1:1. Valid before and after resolution. */
export async function buildRedeemPairIx(
  connection: Connection,
  p: { signer: PublicKey; market: PmMarketState; amountRaw: bigint },
): Promise<TransactionInstruction> {
  const { market } = p;
  return methodsOf(connection).redeemPair!(new BN(p.amountRaw.toString()))
    .accountsPartial({
      signer: p.signer,
      market: market.address,
      collateralMint: market.collateralMint,
      yesMint: pmYesMint(market.address),
      noMint: pmNoMint(market.address),
      vault: pmVault(market.address),
      userYes: ataOf(market.yesMint, p.signer),
      userNo: ataOf(market.noMint, p.signer),
      userCollateral: ataOf(market.collateralMint, p.signer),
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .instruction();
}

/**
 * After a market resolves, `withdraw_liquidity` is refused ("Market already resolved"), but the
 * LP's stake is still recoverable: `claim_lp_residuals` is allowed at any time and hands the LP
 * its YES and NO tokens, which `redeem_pair` and `claim_winnings` turn back into USDC.
 */
export async function buildClaimLpResidualsIx(
  connection: Connection,
  p: { signer: PublicKey; market: PmMarketState },
): Promise<TransactionInstruction> {
  const { market } = p;
  return methodsOf(connection).claimLpResiduals!()
    .accountsPartial({
      signer: p.signer,
      market: market.address,
      yesMint: pmYesMint(market.address),
      noMint: pmNoMint(market.address),
      lpPosition: lpPositionPda(market.address, p.signer),
      userYes: ataOf(market.yesMint, p.signer),
      userNo: ataOf(market.noMint, p.signer),
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .instruction();
}
