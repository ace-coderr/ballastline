/** Devnet wallet funding helpers (SOL and the official mock USDC only). */
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { SystemProgram, type Connection, type Keypair, type PublicKey } from "@solana/web3.js";
import { DEVNET_USDC_MINT, tokenBalance } from "@ballastline/engine";
import { sendTx } from "./lib";

export const usdcBalance = (conn: Connection, owner: PublicKey) =>
  tokenBalance(conn, getAssociatedTokenAddressSync(DEVNET_USDC_MINT, owner, true));

/** Top a wallet up to the wanted SOL and mock-USDC balances from `from`. */
export async function topUpWallet(
  conn: Connection,
  from: Keypair,
  to: PublicKey,
  wantSolLamports: number,
  wantUsdcRaw: bigint,
): Promise<void> {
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
  const have = await usdcBalance(conn, to);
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
  if (ixs.length > 0) await sendTx(conn, from, ixs);
}
