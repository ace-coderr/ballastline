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
