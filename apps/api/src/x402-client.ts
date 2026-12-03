/**
 * The paying side of x402 on devnet: what an agent does after it reads the payment
 * requirements. Used by the demo script and the tests; agents can copy it.
 */
import { createTransferCheckedInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  ComputeBudgetProgram,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
  type Connection,
  type Keypair,
} from "@solana/web3.js";
import { DEVNET_USDC_MINT } from "@ballastline/engine";
import type { PaymentPayload, PaymentRequired, ResourceInfo } from "./x402";

const MEMO_PROGRAM = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");

/** Build and partially sign the payment: the server adds the fee-payer signature and submits it. */
export async function createPayment(
  conn: Connection,
  payer: Keypair,
  required: PaymentRequired,
  resource: ResourceInfo = required.resource,
): Promise<PaymentPayload> {
  const accepted = required.accepts[0];
  if (!accepted) throw new Error("No payment option offered");
  const feePayer = new PublicKey(accepted.extra.feePayer);
  const payTo = new PublicKey(accepted.payTo);
  const mint = new PublicKey(accepted.asset);
  if (!mint.equals(DEVNET_USDC_MINT)) throw new Error("Unexpected payment asset");
  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("hex");
  const ixs = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 30_000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }),
    createTransferCheckedInstruction(
      getAssociatedTokenAddressSync(mint, payer.publicKey, true),
      mint,
      getAssociatedTokenAddressSync(mint, payTo, true),
      payer.publicKey,
      BigInt(accepted.amount),
      6,
    ),
    new TransactionInstruction({
      programId: MEMO_PROGRAM,
      keys: [],
      data: Buffer.from(accepted.extra.memo ?? nonce, "utf8"),
    }),
  ];
  const { blockhash } = await conn.getLatestBlockhash("confirmed");
  const tx = new VersionedTransaction(
    new TransactionMessage({
      payerKey: feePayer,
      recentBlockhash: blockhash,
      instructions: ixs,
    }).compileToV0Message(),
  );
  tx.sign([payer]); // only the payer's signature; the fee payer's slot stays empty
  return {
    x402Version: 2,
    resource,
    accepted,
    payload: { transaction: Buffer.from(tx.serialize()).toString("base64") },
  };
}
