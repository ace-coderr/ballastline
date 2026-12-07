/**
 * A small, capped devnet SOL drip for brand-new wallets, so a first-time visitor can pay network
 * fees without hunting for a faucet. OFF unless DRIP_ENABLED=1 and DRIP_KEY is set.
 *
 * No database: the limits are read from chain. A wallet qualifies only if it has never held
 * anything (zero balance and no transaction history), which makes the per-wallet limit "once".
 * The daily cap counts the drip wallet's own transactions in the last 24 hours, and the drip
 * stops entirely when its balance would fall below a floor. It is a separate wallet holding a
 * fixed small budget, never the deployer.
 */
import { Keypair, PublicKey, SystemProgram, Transaction, type Connection } from "@solana/web3.js";
import type { IncomingMessage, ServerResponse } from "node:http";

export interface DripConfig {
  enabled: boolean;
  key: Keypair | null;
  lamports: number;
  dailyMax: number;
  floorLamports: number;
}

export function loadDripConfig(env: NodeJS.ProcessEnv = process.env): DripConfig {
  const raw = env.DRIP_KEY?.trim();
  return {
    enabled: env.DRIP_ENABLED === "1" && !!raw,
    key: raw ? Keypair.fromSecretKey(Uint8Array.from(JSON.parse(raw) as number[])) : null,
    lamports: Number(env.DRIP_LAMPORTS ?? 50_000_000),
    dailyMax: Number(env.DRIP_DAILY_MAX ?? 20),
    floorLamports: Number(env.DRIP_FLOOR_LAMPORTS ?? 200_000_000),
  };
}

export interface DripFacts {
  enabled: boolean;
  walletLamports: number;
  walletHasHistory: boolean;
  dripBalance: number;
  sentToday: number;
}

export type DripDecision = { ok: true } | { ok: false; reason: string; message: string };

/** The whole policy in one pure function, so it can be tested without a network. */
export function dripDecision(f: DripFacts, c: Omit<DripConfig, "key" | "enabled">): DripDecision {
  if (!f.enabled)
    return { ok: false, reason: "disabled", message: "The SOL drip is not switched on." };
  if (f.walletLamports > 0 || f.walletHasHistory)
    return {
      ok: false,
      reason: "not_new",
      message: "The drip is only for brand-new wallets that have never held anything.",
    };
  if (f.sentToday >= c.dailyMax)
    return {
      ok: false,
      reason: "daily_cap",
      message: "Today's drip budget is used up. Use faucet.solana.com, or try again tomorrow.",
    };
  if (f.dripBalance - c.lamports < c.floorLamports)
    return {
      ok: false,
      reason: "floor",
      message: "The drip wallet is at its reserve floor. Use faucet.solana.com.",
    };
  return { ok: true };
}

type Send = (res: ServerResponse, status: number, body: unknown) => void;

export async function dripHandler(
  req: IncomingMessage & { body?: unknown },
  res: ServerResponse,
  conn: Connection,
  cfg: DripConfig,
  send: Send,
): Promise<void> {
  if (req.method !== "POST") {
    send(res, 405, { error: "use_post" });
    return;
  }
  const raw = (req.body as { wallet?: unknown } | undefined)?.wallet;
  let wallet: PublicKey;
  try {
    wallet = new PublicKey(String(raw));
  } catch {
    send(res, 400, { ok: false, reason: "bad_wallet", message: "That is not a Solana address." });
    return;
  }
  if (!cfg.enabled || !cfg.key) {
    send(
      res,
      200,
      dripDecision(
        {
          enabled: false,
          walletLamports: 0,
          walletHasHistory: false,
          dripBalance: 0,
          sentToday: 0,
        },
        cfg,
      ),
    );
    return;
  }
  const since = Math.floor(Date.now() / 1000) - 86_400;
  const [walletLamports, history, dripBalance, mine] = await Promise.all([
    conn.getBalance(wallet),
    conn.getSignaturesForAddress(wallet, { limit: 1 }),
    conn.getBalance(cfg.key.publicKey),
    conn.getSignaturesForAddress(cfg.key.publicKey, { limit: 200 }),
  ]);
  // The same wallet also pays the mock-USDC fallback; those transactions carry their own memo.
  const sentToday = mine.filter(
    (s) => (s.blockTime ?? 0) > since && !s.err && !(s.memo ?? "").includes("usdc-drip"),
  ).length;
  const d = dripDecision(
    { enabled: true, walletLamports, walletHasHistory: history.length > 0, dripBalance, sentToday },
    cfg,
  );
  if (!d.ok) {
    send(res, 200, d);
    return;
  }
  const tx = new Transaction().add(
    SystemProgram.transfer({
      fromPubkey: cfg.key.publicKey,
      toPubkey: wallet,
      lamports: cfg.lamports,
    }),
  );
  tx.feePayer = cfg.key.publicKey;
  tx.recentBlockhash = (await conn.getLatestBlockhash()).blockhash;
  tx.sign(cfg.key);
  const signature = await conn.sendRawTransaction(tx.serialize());
  send(res, 200, { ok: true, signature, sol: cfg.lamports / 1e9 });
}
