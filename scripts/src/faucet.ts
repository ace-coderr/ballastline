/**
 * Ask the official pm-AMM devnet faucet for mock USDC for ONE wallet.
 * Used only when the liquidity wallet is short; never rotates wallets and never
 * retries around a rate limit. The faucet allows 1 request per wallet per hour.
 */
export const PM_AMM_FAUCET = "https://pm-amm-devnet.vercel.app/api/faucet";

export interface FaucetResult {
  ok: boolean;
  amount?: number | undefined;
  signature?: string | undefined;
  /** Why it did not pay out, in the faucet's own words. */
  message?: string | undefined;
  rateLimited?: boolean | undefined;
}

export async function requestFaucet(wallet: string): Promise<FaucetResult> {
  try {
    const res = await fetch(PM_AMM_FAUCET, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ wallet, role: "builder" }),
    });
    const body = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      amount?: number;
      signature?: string;
      error?: string;
    };
    if (res.ok && body.ok) return { ok: true, amount: body.amount, signature: body.signature };
    return {
      ok: false,
      message: body.error ?? `HTTP ${res.status}`,
      rateLimited: res.status === 429,
    };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}
