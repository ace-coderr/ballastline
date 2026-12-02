import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  sendAndConfirmTransaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DEVNET_RPC, explorerTx } from "@ballastline/engine";

/**
 * Where devnet keypairs live. Never inside the repo.
 * Override with BALLASTLINE_KEYS; in CI the keys come from secrets instead
 * (see keyFromEnvOrFile).
 */
export const KEYS_DIR = process.env.BALLASTLINE_KEYS ?? join(homedir(), ".ballastline", "keys");

export const connection = () =>
  new Connection(process.env.DEVNET_RPC_URL ?? DEVNET_RPC, "confirmed");

/** Load a keypair from env var `<ENV>` (JSON array) if set, else from KEYS_DIR/<name>.json. */
export function keyFromEnvOrFile(name: string, envVar?: string): Keypair {
  const fromEnv = envVar ? process.env[envVar] : undefined;
  if (fromEnv) return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fromEnv) as number[]));
  const path = join(KEYS_DIR, `${name}.json`);
  if (!existsSync(path)) throw new Error(`Missing keypair ${path}`);
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf8")) as number[]));
}

/** Like keyFromEnvOrFile but creates the key file if it does not exist (local use only). */
export function loadOrCreateKey(name: string): Keypair {
  const path = join(KEYS_DIR, `${name}.json`);
  if (!existsSync(path)) {
    mkdirSync(KEYS_DIR, { recursive: true });
    writeFileSync(path, JSON.stringify(Array.from(Keypair.generate().secretKey)), { mode: 0o600 });
  }
  return keyFromEnvOrFile(name);
}

export async function sendTx(
  conn: Connection,
  payer: Keypair,
  ixs: TransactionInstruction[],
  extraSigners: Keypair[] = [],
  computeUnits = 600_000,
): Promise<string> {
  const tx = new Transaction().add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: computeUnits }),
    ...ixs,
  );
  const sig = await sendAndConfirmTransaction(conn, tx, [payer, ...extraSigners], {
    commitment: "confirmed",
  });
  console.log(`  tx ${sig}\n     ${explorerTx(sig)}`);
  return sig;
}

export const sol = (lamports: number) => (lamports / 1e9).toFixed(4);

export async function topUp(
  conn: Connection,
  from: Keypair,
  to: PublicKey,
  minLamports: number,
  topUpLamports: number,
): Promise<void> {
  const { SystemProgram } = await import("@solana/web3.js");
  const bal = await conn.getBalance(to);
  if (bal >= minLamports) return;
  console.log(`  funding ${to.toBase58().slice(0, 8)}… with ${sol(topUpLamports)} SOL`);
  await sendTx(conn, from, [
    SystemProgram.transfer({ fromPubkey: from.publicKey, toPubkey: to, lamports: topUpLamports }),
  ]);
}
