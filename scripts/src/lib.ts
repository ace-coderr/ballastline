import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  type VersionedTransaction,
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

const sleepMs = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Public devnet RPC rate-limits hard. Retry 429s and network blips with backoff. */
const retryingFetch: typeof fetch = async (input, init) => {
  let delay = 600;
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(input, init);
      if (res.status !== 429 && res.status < 500) return res;
      if (attempt >= 9) return res;
    } catch (e) {
      if (attempt >= 9) throw e;
    }
    await sleepMs(delay);
    delay = Math.min(delay * 2, 8000);
  }
};

export const connection = () =>
  // `||`, not `??`: GitHub Actions passes an empty string for a secret that is not set.
  new Connection(process.env.DEVNET_RPC_URL || DEVNET_RPC, {
    commitment: "confirmed",
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    fetch: retryingFetch as any,
    disableRetryOnRateLimit: true,
  });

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

/** Poll for confirmation (no websocket): robust against RPC rate limits. */
export async function confirmBySignature(conn: Connection, sig: string, timeoutMs = 90_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const { value } = await conn.getSignatureStatuses([sig]);
    const st = value[0];
    if (st?.err) throw new Error(`Transaction ${sig} failed: ${JSON.stringify(st.err)}`);
    if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized"))
      return;
    await sleepMs(1500);
  }
  throw new Error(`Timed out confirming ${sig}`);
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
  tx.feePayer = payer.publicKey;
  tx.recentBlockhash = (await conn.getLatestBlockhash()).blockhash;
  tx.sign(payer, ...extraSigners);
  const sig = await conn.sendRawTransaction(tx.serialize(), { maxRetries: 3 });
  await confirmBySignature(conn, sig);
  console.log(`  tx ${sig}
     ${explorerTx(sig)}`);
  await sleepMs(300);
  return sig;
}

export async function sendVersioned(conn: Connection, tx: VersionedTransaction): Promise<string> {
  const sig = await conn.sendRawTransaction(tx.serialize(), { maxRetries: 3 });
  await confirmBySignature(conn, sig);
  console.log(`  tx ${sig}
     ${explorerTx(sig)}`);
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
