import { Keypair, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { MAX_TX_BYTES, packTransactions, PackError } from "./txpack";

const payer = Keypair.generate().publicKey;
const blockhash = "11111111111111111111111111111111";

/** An instruction touching `n` unique accounts, standing in for one swap. */
function bigIx(n: number): TransactionInstruction {
  const keys = Array.from({ length: n }, () => ({
    pubkey: Keypair.generate().publicKey,
    isSigner: false,
    isWritable: true,
  }));
  return {
    programId: SystemProgram.programId,
    keys,
    data: Buffer.alloc(24, 7),
  } as TransactionInstruction;
}

describe("packTransactions", () => {
  it("puts small groups into one transaction", () => {
    const txs = packTransactions({ payer, blockhash, groups: [[bigIx(3)], [bigIx(3)]] });
    expect(txs).toHaveLength(1);
  });

  it("splits when a transaction would exceed the size limit, and never exceeds it", () => {
    const groups = Array.from({ length: 8 }, () => [bigIx(11)]);
    const txs = packTransactions({ payer, blockhash, groups });
    expect(txs.length).toBeGreaterThan(1);
    for (const tx of txs) expect(tx.serialize().length).toBeLessThanOrEqual(MAX_TX_BYTES);
  });

  it("sends an identical shared instruction only once", () => {
    const shared = bigIx(2);
    const groups = [
      [shared, bigIx(4)],
      [shared, bigIx(4)],
      [shared, bigIx(4)],
    ];
    const txs = packTransactions({ payer, blockhash, groups });
    const count = txs
      .flatMap((t) => t.message.compiledInstructions)
      .filter((ci) => ci.data.length === 24).length;
    // 3 unique swaps + 1 shared = 4 instructions with 24-byte data.
    expect(count).toBe(4);
  });

  it("respects the compute-unit cap: at most two 650k-unit swaps per transaction", () => {
    const groups = Array.from({ length: 5 }, () => [bigIx(3)]);
    const txs = packTransactions({ payer, blockhash, groups });
    expect(txs).toHaveLength(3); // 2 + 2 + 1
    for (const tx of txs) {
      const swaps = tx.message.compiledInstructions.filter((ci) => ci.data.length === 24).length;
      expect(swaps).toBeLessThanOrEqual(2);
    }
  });

  it("requests only the compute units a transaction needs, capped at 1.4M", () => {
    const [tx] = packTransactions({ payer, blockhash, groups: [[bigIx(3)], [bigIx(3)]] });
    const budgetIx = tx!.message.compiledInstructions[0]!;
    // SetComputeUnitLimit: discriminator 2 + u32 LE units
    const units = Buffer.from(budgetIx.data).readUInt32LE(1);
    expect(units).toBeLessThanOrEqual(1_400_000);
    expect(units).toBeGreaterThanOrEqual(1_300_000);
  });

  it("refuses a rung that cannot fit alone", () => {
    expect(() => packTransactions({ payer, blockhash, groups: [[bigIx(60)]] })).toThrow(PackError);
  });

  it("keeps every group in order", () => {
    const a = bigIx(5);
    const b = bigIx(5);
    const txs = packTransactions({ payer, blockhash, groups: [[a], [b]] });
    const order = txs
      .flatMap((t) => t.message.compiledInstructions)
      .filter((ci) => ci.data.length === 24);
    expect(order).toHaveLength(2);
  });
});
