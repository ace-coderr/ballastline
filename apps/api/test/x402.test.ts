import { createTransferCheckedInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
  type Connection,
} from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { DEVNET_USDC_MINT } from "@ballastline/engine";
import type { ApiConfig } from "../src/config";
import { PaymentError, requirements, verifyPayment, type PaymentPayload } from "../src/x402";

const feePayer = Keypair.generate();
const payer = Keypair.generate();
const payTo = Keypair.generate().publicKey;
const cfg: ApiConfig = { rpc: "x", feePayer, payTo, priceRaw: 10_000n, origins: [] };
const BLOCKHASH = "11111111111111111111111111111111";
const ok = { simulateTransaction: async () => ({ value: { err: null } }) } as unknown as Connection;

const ata = (mint: PublicKey, owner: PublicKey) => getAssociatedTokenAddressSync(mint, owner, true);
const transfer = (amount: bigint, dest = ata(DEVNET_USDC_MINT, payTo), mint = DEVNET_USDC_MINT) =>
  createTransferCheckedInstruction(
    ata(mint, payer.publicKey),
    mint,
    dest,
    payer.publicKey,
    amount,
    6,
  );
const budget = () => [
  ComputeBudgetProgram.setComputeUnitLimit({ units: 30_000 }),
  ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }),
];

function payment(
  ixs: TransactionInstruction[],
  opts: { payerKey?: PublicKey; accepted?: Partial<ReturnType<typeof requirements>> } = {},
): PaymentPayload {
  const tx = new VersionedTransaction(
    new TransactionMessage({
      payerKey: opts.payerKey ?? feePayer.publicKey,
      recentBlockhash: BLOCKHASH,
      instructions: ixs,
    }).compileToV0Message(),
  );
  tx.sign([payer]);
  return {
    x402Version: 2,
    accepted: { ...requirements(cfg), ...opts.accepted },
    payload: { transaction: Buffer.from(tx.serialize()).toString("base64") },
  };
}

const reject = async (p: PaymentPayload, conn: Connection = ok) => {
  try {
    await verifyPayment(conn, cfg, p);
  } catch (e) {
    expect(e).toBeInstanceOf(PaymentError);
    return (e as Error).message;
  }
  throw new Error("payment was accepted");
};

describe("x402 payment verification", () => {
  it("accepts an exact payment and returns the payer", async () => {
    const v = await verifyPayment(ok, cfg, payment([...budget(), transfer(10_000n)]));
    expect(v.payer.equals(payer.publicKey)).toBe(true);
  });

  it("accepts an overpayment", async () => {
    await verifyPayment(ok, cfg, payment([...budget(), transfer(50_000n)]));
  });

  it("rejects an amount below the price", async () => {
    expect(await reject(payment([...budget(), transfer(9_999n)]))).toBe("amount_too_low");
  });

  it("rejects a payment to someone else", async () => {
    const other = ata(DEVNET_USDC_MINT, Keypair.generate().publicKey);
    expect(await reject(payment([...budget(), transfer(10_000n, other)]))).toBe(
      "wrong_destination",
    );
  });

  it("rejects a different token", async () => {
    const mint = Keypair.generate().publicKey;
    expect(await reject(payment([...budget(), transfer(10_000n, ata(mint, payTo), mint)]))).toBe(
      "wrong_mint",
    );
  });

  it("rejects two transfers (ambiguous payment)", async () => {
    expect(await reject(payment([...budget(), transfer(10_000n), transfer(10_000n)]))).toBe(
      "expected_exactly_one_transfer",
    );
  });

  it("rejects a transaction with no transfer", async () => {
    const memo = new TransactionInstruction({
      programId: new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"),
      keys: [{ pubkey: payer.publicKey, isSigner: true, isWritable: false }],
      data: Buffer.from("hi"),
    });
    expect(await reject(payment([...budget(), memo]))).toBe("expected_exactly_one_transfer");
  });

  it("rejects a transaction whose fee payer is not ours", async () => {
    expect(
      await reject(payment([...budget(), transfer(10_000n)], { payerKey: payer.publicKey })),
    ).toBe("wrong_fee_payer");
  });

  it("never lets the fee payer appear in an instruction", async () => {
    const drain = SystemProgram.transfer({
      fromPubkey: feePayer.publicKey,
      toPubkey: payer.publicKey,
      lamports: 1_000_000,
    });
    expect(await reject(payment([...budget(), transfer(10_000n), drain]))).toBe(
      "fee_payer_in_instruction",
    );
  });

  it("rejects programs outside the allowlist", async () => {
    const x = new TransactionInstruction({
      programId: Keypair.generate().publicKey,
      keys: [],
      data: Buffer.alloc(1),
    });
    expect(await reject(payment([...budget(), transfer(10_000n), x]))).toBe("program_not_allowed");
  });

  it("rejects an expensive priority fee", async () => {
    const pricey = [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 30_000 }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 5_000_000 }),
    ];
    expect(await reject(payment([...pricey, transfer(10_000n)]))).toBe("compute_price_too_high");
  });

  it("rejects a huge compute limit", async () => {
    const big = [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 })];
    expect(await reject(payment([...big, transfer(10_000n)]))).toBe("compute_limit_too_high");
  });

  it("rejects requirements that do not match the offer", async () => {
    expect(
      await reject(payment([...budget(), transfer(10_000n)], { accepted: { amount: "1" } })),
    ).toBe("accepted_requirements_do_not_match");
  });

  it("rejects when the simulation fails (for example no signature or no funds)", async () => {
    const bad = {
      simulateTransaction: async () => ({ value: { err: "InsufficientFunds" } }),
    } as unknown as Connection;
    expect(await reject(payment([...budget(), transfer(10_000n)]), bad)).toMatch(
      /^simulation_failed/,
    );
  });

  it("rejects garbage", async () => {
    const p = payment([...budget(), transfer(10_000n)]);
    p.payload.transaction = "AAAA";
    expect(await reject(p)).toBe("transaction_not_decodable");
  });
});
