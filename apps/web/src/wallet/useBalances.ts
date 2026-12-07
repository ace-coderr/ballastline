import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { useCallback, useEffect, useState } from "react";
import { DEVNET_USDC_MINT, rawToUsdc } from "@ballastline/engine";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { CONFIG } from "../lib/config";
import { errorMessage } from "../lib/format";

export const BALANCES_CHANGED = "ballastline:balances-changed";
export const notifyBalancesChanged = () => window.dispatchEvent(new Event(BALANCES_CHANGED));

export interface Balances {
  sol: number | null;
  usdcRaw: bigint | null;
  usdc: string | null;
  error?: string;
  refresh: () => void;
}

export function useBalances(): Balances {
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const [state, setState] = useState<Omit<Balances, "refresh">>({
    sol: null,
    usdcRaw: null,
    usdc: null,
  });
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    window.addEventListener(BALANCES_CHANGED, refresh);
    // Balances change outside the page too (a faucet, another tab), so re-read them every 12 seconds.
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") refresh();
    }, 12_000);
    return () => {
      window.removeEventListener(BALANCES_CHANGED, refresh);
      clearInterval(timer);
    };
  }, [refresh]);

  useEffect(() => {
    if (!publicKey) {
      setState({ sol: null, usdcRaw: null, usdc: null });
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const lamports = await connection.getBalance(publicKey);
        const ata = getAssociatedTokenAddressSync(DEVNET_USDC_MINT, publicKey, true);
        const info = await connection.getAccountInfo(ata);
        const raw =
          info && info.data.length >= 72 ? Buffer.from(info.data).readBigUInt64LE(64) : 0n;
        if (!cancelled) setState({ sol: lamports / 1e9, usdcRaw: raw, usdc: rawToUsdc(raw) });
      } catch (e) {
        if (!cancelled) setState((s) => ({ ...s, error: errorMessage(e) }));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [connection, publicKey, tick]);

  return { ...state, refresh };
}

export interface FaucetOutcome {
  ok: boolean;
  message: string;
  /** The official faucet refused for a rate limit or its daily cap (HTTP 429). */
  rateLimited?: boolean;
}

/** One request to the official pm-AMM devnet faucet (1,000 mock USDC per wallet per hour). */
export async function requestMockUsdc(wallet: string): Promise<FaucetOutcome> {
  try {
    const res = await fetch(CONFIG.faucet, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ wallet, role: "builder" }),
    });
    const body = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      amount?: number;
      error?: string;
    };
    if (res.ok && body.ok) {
      notifyBalancesChanged();
      // The mint lands a few seconds after the faucet answers.
      setTimeout(notifyBalancesChanged, 4_000);
      setTimeout(notifyBalancesChanged, 10_000);
      return { ok: true, message: `Added ${body.amount ?? 1000} mock USDC.` };
    }
    return {
      ok: false,
      rateLimited: res.status === 429,
      message:
        res.status === 429
          ? `The faucet is rate limited: ${body.error ?? "try again later"}`
          : (body.error ?? `The faucet answered with an error (${res.status}).`),
    };
  } catch (e) {
    return { ok: false, message: `Could not reach the faucet: ${errorMessage(e)}` };
  }
}
