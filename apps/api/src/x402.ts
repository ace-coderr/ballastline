/**
 * x402 "exact" payments on Solana devnet, merchant-sponsored.
 *
 * This follows the public x402 v2 SVM `exact` scheme: the server answers 402 with the
 * requirements, the client builds a token transfer to `payTo` with the server's `feePayer` as
 * transaction fee payer and signs it, and the server checks it, adds the fee-payer signature
 * and submits it. The merchant is its own sponsor, so no third-party facilitator is involved
 * and the official pm-AMM mock USDC works. Payment is taken only after the paid work succeeds.
 *
 * Sponsor safety (spec section 2.1): the fee payer never appears in any instruction, only
 * compute-budget, one TransferChecked and memo instructions are allowed, and the fee payer
 * signs only after the whole transaction has been checked and simulated.
 */
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import {
  ComputeBudgetProgram,
  PublicKey,
  VersionedTransaction,
  type Connection,
} from "@solana/web3.js";
import { DEVNET_USDC_MINT } from "@ballastline/engine";
import type { ApiConfig } from "./config";

/** CAIP-2 id for devnet: the first 32 characters of its genesis hash. */
export const DEVNET_NETWORK = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1";
const MEMO_PROGRAM = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const MAX_COMPUTE_UNITS = 400_000;
const MAX_PRICE_MICROLAMPORTS = 50_000;

export interface PaymentRequirements {
  scheme: "exact";
  network: string;
  amount: string;
  asset: string;
  payTo: string;
  maxTimeoutSeconds: number;
  extra: { feePayer: string; memo?: string };
}

export interface ResourceInfo {
  url: string;
  description: string;
  mimeType: string;
}

export interface PaymentRequired {
  x402Version: 2;
  error: string;
  resource: ResourceInfo;
  accepts: PaymentRequirements[];
}

export interface PaymentPayload {
  x402Version: number;
  resource?: ResourceInfo;
  accepted: PaymentRequirements;
  payload: { transaction: string };
}

export interface SettlementResponse {
  success: boolean;
  transaction: string;
  network: string;
  payer: string;
  errorReason?: string;
}

export class PaymentError extends Error {}

export const paymentsEnabled = (cfg: ApiConfig) => cfg.feePayer !== null;

export function requirements(cfg: ApiConfig): PaymentRequirements {
  if (!cfg.feePayer) throw new PaymentError("payments_not_configured");
  return {
    scheme: "exact",
    network: DEVNET_NETWORK,
    amount: cfg.priceRaw.toString(),
    asset: DEVNET_USDC_MINT.toBase58(),
    payTo: cfg.payTo.toBase58(),
    maxTimeoutSeconds: 60,
    extra: { feePayer: cfg.feePayer.publicKey.toBase58() },
  };
}

export function paymentRequired(
  cfg: ApiConfig,
  resource: ResourceInfo,
  error = "Payment required to access this resource",
): PaymentRequired {
  return { x402Version: 2, error, resource, accepts: [requirements(cfg)] };
}

/** A payment that passed every check but has not been submitted yet. */
export interface VerifiedPayment {
  tx: VersionedTransaction;
  payer: PublicKey;
}

/**
 * Check a payment without spending anything: transaction shape, the one matching transfer,
 * fee-payer isolation, a real signature from the payer, and a successful simulation.
 */
export async function verifyPayment(
  conn: Connection,
  cfg: ApiConfig,
  payload: PaymentPayload,
): Promise<VerifiedPayment> {
  const want = requirements(cfg);
  const feePayer = cfg.feePayer!;
  const got = payload?.accepted;
  if (
    !got ||
    got.scheme !== want.scheme ||
    got.network !== want.network ||
    got.asset !== want.asset ||
    got.payTo !== want.payTo ||
    BigInt(got.amount) < BigInt(want.amount)
  ) {
    throw new PaymentError("accepted_requirements_do_not_match");
  }
  const b64 = payload.payload?.transaction;
  if (typeof b64 !== "string" || b64.length === 0) throw new PaymentError("missing_transaction");

  let tx: VersionedTransaction;
  try {
    tx = VersionedTransaction.deserialize(Buffer.from(b64, "base64"));
  } catch {
    throw new PaymentError("transaction_not_decodable");
  }
  const msg = tx.message;
  if (msg.addressTableLookups.length > 0)
    throw new PaymentError("address_lookup_tables_not_allowed");
  const keys = msg.staticAccountKeys;
  if (!keys[0]!.equals(feePayer.publicKey)) throw new PaymentError("wrong_fee_payer");
  if (msg.header.numRequiredSignatures !== 2) throw new PaymentError("unexpected_signer_count");
  const payer = keys[1]!;

  const ata = (owner: PublicKey) => getAssociatedTokenAddressSync(DEVNET_USDC_MINT, owner, true);
  const destination = ata(cfg.payTo);
  let transfers = 0;
  for (const ix of msg.compiledInstructions) {
    const program = keys[ix.programIdIndex]!;
    // Fee payer isolation: index 0 may not appear in any instruction.
    if (ix.programIdIndex === 0 || ix.accountKeyIndexes.includes(0))
      throw new PaymentError("fee_payer_in_instruction");
    const data = Buffer.from(ix.data);
    if (program.equals(ComputeBudgetProgram.programId)) {
      const tag = data[0];
      if (tag === 2) {
        if (data.readUInt32LE(1) > MAX_COMPUTE_UNITS)
          throw new PaymentError("compute_limit_too_high");
      } else if (tag === 3) {
        if (data.readBigUInt64LE(1) > BigInt(MAX_PRICE_MICROLAMPORTS))
          throw new PaymentError("compute_price_too_high");
      } else throw new PaymentError("compute_instruction_not_allowed");
    } else if (program.equals(MEMO_PROGRAM)) {
      if (data.length > 256) throw new PaymentError("memo_too_long");
    } else if (program.equals(TOKEN_PROGRAM_ID)) {
      if (data[0] !== 12 || data.length !== 10)
        throw new PaymentError("token_instruction_not_allowed");
      const [source, mint, dest, authority] = ix.accountKeyIndexes.map((i) => keys[i]!);
      if (!mint!.equals(DEVNET_USDC_MINT)) throw new PaymentError("wrong_mint");
      if (!dest!.equals(destination)) throw new PaymentError("wrong_destination");
      if (!authority!.equals(payer)) throw new PaymentError("authority_is_not_the_payer");
      if (!source!.equals(ata(payer))) throw new PaymentError("source_is_not_the_payers_account");
      if (data.readUInt8(9) !== 6) throw new PaymentError("wrong_decimals");
      if (data.readBigUInt64LE(1) < BigInt(want.amount)) throw new PaymentError("amount_too_low");
      transfers++;
    } else {
      throw new PaymentError("program_not_allowed");
    }
  }
  if (transfers !== 1) throw new PaymentError("expected_exactly_one_transfer");

  // The payer's signature must be real: sign as fee payer, then simulate with checks on.
  tx.sign([feePayer]);
  const sim = await conn.simulateTransaction(tx, { sigVerify: true, commitment: "confirmed" });
  if (sim.value.err) throw new PaymentError(`simulation_failed: ${JSON.stringify(sim.value.err)}`);
  return { tx, payer };
}

const settled = new Set<string>();

/** Submit a verified payment and wait for it to land. */
export async function settlePayment(
  conn: Connection,
  v: VerifiedPayment,
): Promise<SettlementResponse> {
  const signature = bs58Encode(v.tx.signatures[0]!);
  if (settled.has(signature)) throw new PaymentError("duplicate_settlement");
  const known = await conn.getSignatureStatuses([signature], { searchTransactionHistory: true });
  if (known.value[0]) throw new PaymentError("duplicate_settlement");
  settled.add(signature);
  try {
    await conn.sendRawTransaction(v.tx.serialize(), { skipPreflight: true, maxRetries: 3 });
    const start = Date.now();
    for (;;) {
      const { value } = await conn.getSignatureStatuses([signature]);
      const st = value[0];
      if (st?.err) throw new PaymentError(`settlement_failed: ${JSON.stringify(st.err)}`);
      if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized"))
        break;
      if (Date.now() - start > 45_000) throw new PaymentError("settlement_timeout");
      await new Promise((r) => setTimeout(r, 1000));
    }
  } catch (e) {
    settled.delete(signature);
    throw e;
  }
  return {
    success: true,
    transaction: signature,
    network: DEVNET_NETWORK,
    payer: v.payer.toBase58(),
  };
}

// Base58 for a signature (avoids a dependency: web3.js already ships it via PublicKey-compatible helpers).
const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function bs58Encode(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let out = "";
  while (n > 0n) {
    out = ALPHABET[Number(n % 58n)]! + out;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b === 0) out = "1" + out;
    else break;
  }
  return out;
}

export const encodeHeader = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64");
export function decodeHeader<T>(v: string): T {
  try {
    return JSON.parse(Buffer.from(v, "base64").toString("utf8")) as T;
  } catch {
    throw new PaymentError("payment_header_not_decodable");
  }
}
