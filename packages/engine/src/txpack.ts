/**
 * Pack instruction groups into as few v0 transactions as will fit both the
 * 1232-byte size limit and the 1.4M compute-unit limit. A "group" is a set of
 * instructions that must stay together (one ladder rung: token accounts +
 * swap). Identical instructions across groups (shared fee accounts) are sent
 * once, in the first transaction that needs them.
 */
import {
  ComputeBudgetProgram,
  TransactionMessage,
  VersionedTransaction,
  type PublicKey,
  type TransactionInstruction,
} from "@solana/web3.js";

export const MAX_TX_BYTES = 1232;
export const MAX_TX_COMPUTE_UNITS = 1_400_000;
/** Headroom for compute-budget, token-account and fee-account instructions. */
export const TX_COMPUTE_OVERHEAD = 60_000;
/** Measured on devnet: one pm-AMM swap uses about 620k compute units. */
export const SWAP_COMPUTE_UNITS = 650_000;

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
function fitsBytes(payer: PublicKey, blockhash: string, ixs: TransactionInstruction[]): boolean {
  try {
    return compile(payer, blockhash, ixs, 1).serialize().length <= MAX_TX_BYTES;
  } catch {
    return false;
  }
}

export class PackError extends Error {}

export interface PackOptions {
  payer: PublicKey;
  blockhash: string;
  groups: TransactionInstruction[][];
  /** Compute units each group needs (defaults to one swap's worth per group). */
  groupUnits?: number[];
}

export function packTransactions(opts: PackOptions): VersionedTransaction[] {
  const seen = new Set<string>();
  const batches: { ixs: TransactionInstruction[]; units: number }[] = [];
  let current: { ixs: TransactionInstruction[]; units: number } = { ixs: [], units: 0 };

  opts.groups.forEach((group, i) => {
    const units = opts.groupUnits?.[i] ?? SWAP_COMPUTE_UNITS;
    if (units + TX_COMPUTE_OVERHEAD > MAX_TX_COMPUTE_UNITS) {
      throw new PackError("A single ladder rung needs more compute than one transaction allows.");
    }
    const fresh = group.filter((ix) => !seen.has(fingerprint(ix)));
    const attempt = [...current.ixs, ...fresh];
    const unitsFit = current.units + units + TX_COMPUTE_OVERHEAD <= MAX_TX_COMPUTE_UNITS;
    if (unitsFit && fitsBytes(opts.payer, opts.blockhash, attempt)) {
      current = { ixs: attempt, units: current.units + units };
    } else {
      if (current.ixs.length > 0) batches.push(current);
      if (!fitsBytes(opts.payer, opts.blockhash, fresh)) {
        throw new PackError("A single ladder rung does not fit in one transaction.");
      }
      current = { ixs: fresh, units };
    }
    fresh.forEach((ix) => seen.add(fingerprint(ix)));
  });
  if (current.ixs.length > 0) batches.push(current);

  return batches.map((b) =>
    compile(
      opts.payer,
      opts.blockhash,
      b.ixs,
      Math.min(MAX_TX_COMPUTE_UNITS, b.units + TX_COMPUTE_OVERHEAD),
    ),
  );
}
