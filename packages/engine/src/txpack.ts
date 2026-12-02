/**
 * Pack instruction groups into as few v0 transactions as will fit the 1232-byte
 * limit. A "group" is a set of instructions that must stay together (one
 * ladder rung: token accounts + swap). Identical instructions across groups
 * (shared fee accounts) are sent once, in the first transaction that needs them.
 */
import {
  ComputeBudgetProgram,
  TransactionMessage,
  VersionedTransaction,
  type PublicKey,
  type TransactionInstruction,
} from "@solana/web3.js";

export const MAX_TX_BYTES = 1232;

const fingerprint = (ix: TransactionInstruction): string =>
  [
    ix.programId.toBase58(),
    ...ix.keys.map((k) => `${k.pubkey.toBase58()}:${k.isSigner ? 1 : 0}${k.isWritable ? 1 : 0}`),
    Buffer.from(ix.data).toString("hex"),
  ].join("|");

function compile(
  payer: PublicKey,
  blockhash: string,
  ixs: TransactionInstruction[],
  computeUnits: number,
): VersionedTransaction {
  const msg = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: blockhash,
    instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: computeUnits }), ...ixs],
  }).compileToV0Message();
  return new VersionedTransaction(msg);
}

/** A transaction fits if it compiles (account limits) and serialises within the byte limit. */
function fits(
  payer: PublicKey,
  blockhash: string,
  ixs: TransactionInstruction[],
  units: number,
): boolean {
  try {
    return compile(payer, blockhash, ixs, units).serialize().length <= MAX_TX_BYTES;
  } catch {
    return false;
  }
}

export class PackError extends Error {}

export function packTransactions(opts: {
  payer: PublicKey;
  blockhash: string;
  groups: TransactionInstruction[][];
  /** Compute-unit limit requested for each transaction. */
  computeUnits?: number;
}): VersionedTransaction[] {
  const units = opts.computeUnits ?? 1_000_000;
  const seen = new Set<string>();
  const batches: TransactionInstruction[][] = [];
  let current: TransactionInstruction[] = [];

  for (const group of opts.groups) {
    const fresh = group.filter((ix) => {
      const f = fingerprint(ix);
      if (seen.has(f)) return false;
      return true;
    });
    // Try the group in the current transaction.
    const attempt = [...current, ...fresh];
    if (fits(opts.payer, opts.blockhash, attempt, units)) {
      current = attempt;
      fresh.forEach((ix) => seen.add(fingerprint(ix)));
      continue;
    }
    if (current.length > 0) batches.push(current);
    // Start a new transaction with the full (non-deduplicated) group: shared
    // instructions already sent are not needed again, but keep the group whole
    // if it did not fit alone.
    const alone = fresh;
    if (!fits(opts.payer, opts.blockhash, alone, units)) {
      throw new PackError("A single ladder rung does not fit in one transaction.");
    }
    current = alone;
    fresh.forEach((ix) => seen.add(fingerprint(ix)));
  }
  if (current.length > 0) batches.push(current);
  return batches.map((b) => compile(opts.payer, opts.blockhash, b, units));
}
