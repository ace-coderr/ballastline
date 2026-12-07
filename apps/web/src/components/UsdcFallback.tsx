import { useState } from "react";
import { CONFIG } from "../lib/config";
import { notifyBalancesChanged } from "../wallet/useBalances";
import { Button } from "./ui";

const REASONS: Record<string, string> = {
  not_new: "This wallet has held mock USDC or bought before, so the fallback is already used.",
  daily_cap: "Today's fallback mock USDC is used up. Try the official faucet again later.",
  floor: "The fallback pot is empty for now. Try the official faucet again later.",
  disabled: "The fallback is not switched on. Try the official faucet again later.",
};

/**
 * Shown only after the official pm-AMM faucet refuses for its rate limit or daily cap: one small
 * grant of mock USDC from the project's capped pot, once per brand-new wallet.
 */
export function UsdcFallback({ address }: { address: string }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function claim() {
    setBusy(true);
    setMsg(null);
    try {
      const r = await fetch(`${CONFIG.api}/api/usdc-drip`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ wallet: address }),
      });
      const j = (await r.json()) as {
        ok?: boolean;
        usdc?: number;
        reason?: string;
        message?: string;
      };
      if (j.ok) {
        setMsg({ ok: true, text: `Sent ${j.usdc} mock USDC. It arrives in a few seconds.` });
        notifyBalancesChanged();
        setTimeout(notifyBalancesChanged, 4000);
        setTimeout(notifyBalancesChanged, 10_000);
      } else {
        setMsg({
          ok: false,
          text: (j.reason && REASONS[j.reason]) ?? j.message ?? "The fallback did not go through.",
        });
      }
    } catch {
      setMsg({ ok: false, text: "Could not reach the fallback. Try the official faucet later." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack" style={{ marginTop: "var(--space-2)" }}>
      <p className="small" style={{ margin: 0 }}>
        The official faucet is out for now. A brand-new wallet can get 25 mock USDC from this
        project instead, once.
      </p>
      {!msg?.ok && (
        <div className="row">
          <Button small variant="secondary" busy={busy} onClick={() => void claim()}>
            Get mock USDC
          </Button>
        </div>
      )}
      {msg && (
        <p
          className="small"
          style={{ margin: 0, color: msg.ok ? "var(--color-success)" : "var(--color-warning)" }}
          role="status"
        >
          {msg.text}
        </p>
      )}
    </div>
  );
}
