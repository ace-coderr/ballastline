/**
 * Mock-USDC fallback for brand-new visitors, used only when the official pm-AMM faucet has hit its
 * global daily cap. Same pattern as the SOL drip: OFF unless the SOL drip is configured (it uses
 * the same small drip wallet, never the liquidity provider's key), and every limit is read from
 * chain, so there is no database.
 *
 *  - Per wallet: once. The wallet must hold no mock USDC and its USDC account must have no history
 *    at all. A purchase needs USDC, so a wallet that ever bought (or was paid by the faucet, or by
 *    this drip) has history and is refused.
 *  - Per day: at most `dailyMax` drips, counted from the drip wallet's own transactions in the last
 *    24 hours that carry the USDC-drip memo.
 *  - Pot: the drip wallet's USDC never goes below `floorRaw`. Funded with $300 and a $50 floor, the
 *    most it can ever pay out is $250.
 */
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { PublicKey, Transaction, TransactionInstruction, type Connection } from "@solana/web3.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { DEVNET_USDC_MINT } from "@ballastline/engine";
import type { DripConfig } from "./drip";

/** Tag on every USDC drip, so the daily count can tell these apart from SOL drips. */
export const USDC_DRIP_MEMO = "ballastline:usdc-drip";
const MEMO_PROGRAM = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");

export interface UsdcDripConfig {
  enabled: boolean;
  amountRaw: bigint;
  dailyMax: number;
  floorRaw: bigint;
  /** SOL the drip wallet must keep to pay the recipient's token-account rent and the fee. */
  minPayerLamports: number;
}

export function loadUsdcDripConfig(
  drip: DripConfig,
  env: NodeJS.ProcessEnv = process.env,
): UsdcDripConfig {
  return {
    enabled: drip.enabled && env.USDC_DRIP_ENABLED !== "0",
    amountRaw: BigInt(env.USDC_DRIP_AMOUNT_RAW ?? 25_000_000),
    dailyMax: Number(env.USDC_DRIP_DAILY_MAX ?? 10),
    floorRaw: BigInt(env.USDC_DRIP_FLOOR_RAW ?? 50_000_000),
    minPayerLamports: 10_000_000,
  };
}

export interface UsdcDripFacts {
  enabled: boolean;
  /** The visitor's mock USDC now (0 if they have no USDC account). */
  walletUsdcRaw: bigint;
  /** Whether the visitor's USDC account has ever been used. */
  walletUsdcHistory: boolean;
  potRaw: bigint;
  payerLamports: number;
  sentToday: number;
}

export type UsdcDripDecision = { ok: true } | { ok: false; reason: string; message: string };

/** The whole policy in one pure function, so it can be tested without a network. */
export function usdcDripDecision(
  f: UsdcDripFacts,
  c: Omit<UsdcDripConfig, "enabled">,
): UsdcDripDecision {
  if (!f.enabled)
    return { ok: false, reason: "disabled", message: "The mock-USDC fallback is not switched on." };
  if (f.walletUsdcRaw > 0n || f.walletUsdcHistory)
    return {
      ok: false,
      reason: "not_new",
      message:
        "The fallback is only for wallets that have never held mock USDC or bought anything.",
    };
  if (f.sentToday >= c.dailyMax)
    return {
      ok: false,
      reason: "daily_cap",
      message: "Today's fallback budget is used up. Try the official faucet again later.",
    };
  if (f.potRaw - c.amountRaw < c.floorRaw || f.payerLamports < c.minPayerLamports)
    return {
      ok: false,
      reason: "floor",
      message: "The fallback pot is empty for now. Try the official faucet again later.",
    };
  return { ok: true };
}

type Send = (res: ServerResponse, status: number, body: unknown) => void;

const usdcOf = async (conn: Connection, account: PublicKey): Promise<bigint> => {
  const info = await conn.getTokenAccountBalance(account).catch(() => null);
  return info ? BigInt(info.value.amount) : 0n;
};

export async function usdcDripHandler(
  req: IncomingMessage & { body?: unknown },
  res: ServerResponse,
  conn: Connection,
  drip: DripConfig,
  cfg: UsdcDripConfig,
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
  const payer = drip.key;
  if (!cfg.enabled || !payer) {
    send(
      res,
      200,
      usdcDripDecision(
        {
          enabled: false,
          walletUsdcRaw: 0n,
          walletUsdcHistory: false,
          potRaw: 0n,
          payerLamports: 0,
          sentToday: 0,
        },
        cfg,
      ),
    );
    return;
  }
  const visitorAta = getAssociatedTokenAddressSync(DEVNET_USDC_MINT, wallet, true);
  const potAta = getAssociatedTokenAddressSync(DEVNET_USDC_MINT, payer.publicKey);
  const since = Math.floor(Date.now() / 1000) - 86_400;
  const [walletUsdcRaw, history, potRaw, payerLamports, mine] = await Promise.all([
    usdcOf(conn, visitorAta),
    conn.getSignaturesForAddress(visitorAta, { limit: 1 }),
    usdcOf(conn, potAta),
    conn.getBalance(payer.publicKey),
    conn.getSignaturesForAddress(payer.publicKey, { limit: 500 }),
  ]);
  const sentToday = mine.filter(
    (s) => (s.blockTime ?? 0) > since && !s.err && (s.memo ?? "").includes(USDC_DRIP_MEMO),
  ).length;
  const d = usdcDripDecision(
    {
      enabled: true,
      walletUsdcRaw,
      walletUsdcHistory: history.length > 0,
      potRaw,
      payerLamports,
      sentToday,
    },
    cfg,
  );
  if (!d.ok) {
    send(res, 200, d);
    return;
  }
  const tx = new Transaction().add(
    createAssociatedTokenAccountIdempotentInstruction(
      payer.publicKey,
      visitorAta,
      wallet,
      DEVNET_USDC_MINT,
    ),
    createTransferCheckedInstruction(
      potAta,
      DEVNET_USDC_MINT,
      visitorAta,
      payer.publicKey,
      cfg.amountRaw,
      6,
    ),
    new TransactionInstruction({
      programId: MEMO_PROGRAM,
      keys: [],
      data: Buffer.from(USDC_DRIP_MEMO, "utf8"),
    }),
  );
  tx.feePayer = payer.publicKey;
  tx.recentBlockhash = (await conn.getLatestBlockhash()).blockhash;
  tx.sign(payer);
  const signature = await conn.sendRawTransaction(tx.serialize());
  send(res, 200, { ok: true, signature, usdc: Number(cfg.amountRaw) / 1e6 });
}
