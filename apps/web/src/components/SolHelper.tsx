import { PublicKey } from "@solana/web3.js";
import { useState } from "react";
import { CONFIG, getConnection } from "../lib/config";
import { useAsync } from "../lib/hooks";
import { notifyBalancesChanged } from "../wallet/useBalances";
import { Button } from "./ui";

interface Health {
  drip?: string;
}

type Eligibility =
  | { state: "off" } // the project has not switched the drip on
  | { state: "eligible" }
  | { state: "used" }; // the wallet has held something before

const REASONS: Record<string, string> = {
  not_new: "This wallet has held devnet SOL before, so the free drip is already used.",
  daily_cap: "Today's free SOL is used up. Use the public faucet, or try again tomorrow.",
  floor: "The free SOL pot is empty for now. Use the public faucet.",
  disabled: "The free SOL drip is not switched on.",
};

/**
 * "Get devnet SOL": why it is needed, a one-click drip for a brand-new wallet when the project's
 * capped drip is on, and always the public faucet link and a copy-address button as the fallback.
 */
export function SolHelper({ address }: { address: string }) {
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [sent, setSent] = useState(false);

  const elig = useAsync<Eligibility>(async () => {
    const r = await fetch(`${CONFIG.api}/api/health`);
    const h = r.ok ? ((await r.json()) as Health) : {};
    if (h.drip !== "enabled") return { state: "off" };
    // A wallet qualifies only if it has never held anything: no balance and no history.
    const conn = getConnection();
    const key = new PublicKey(address);
    const [lamports, history] = await Promise.all([
      conn.getBalance(key),
      conn.getSignaturesForAddress(key, { limit: 1 }),
    ]);
    return lamports === 0 && history.length === 0 ? { state: "eligible" } : { state: "used" };
  }, [address]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setMsg({ ok: false, text: "Could not copy. Select the address and copy it by hand." });
    }
  }

  async function drip() {
    setBusy(true);
    setMsg(null);
    try {
      const r = await fetch(`${CONFIG.api}/api/drip`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ wallet: address }),
      });
      const j = (await r.json()) as {
        ok?: boolean;
        sol?: number;
        reason?: string;
        message?: string;
      };
      if (j.ok) {
        setSent(true);
        setMsg({ ok: true, text: `Sent ${j.sol} devnet SOL. It arrives in a few seconds.` });
        notifyBalancesChanged();
        setTimeout(notifyBalancesChanged, 4000);
        setTimeout(notifyBalancesChanged, 10_000);
      } else {
        setMsg({
          ok: false,
          text: (j.reason && REASONS[j.reason]) ?? j.message ?? "The drip did not go through.",
        });
        if (j.reason === "not_new") elig.reload();
      }
    } catch {
      setMsg({ ok: false, text: "Could not reach the drip. Use the public faucet instead." });
    } finally {
      setBusy(false);
    }
  }

  const eligible = elig.data?.state === "eligible" && !sent;
  const used = elig.data?.state === "used";

  return (
    <div className="stack">
      <p className="small" style={{ margin: 0 }}>
        Devnet SOL pays the network fee for each transaction (about 0.05 is plenty). It is free and
        has no value.
      </p>
      <div className="row">
        {eligible && (
          <Button small busy={busy} onClick={() => void drip()}>
            Get 0.05 devnet SOL
          </Button>
        )}
        <a
          className={`btn small ${eligible ? "secondary" : ""}`}
          href={CONFIG.solFaucet}
          target="_blank"
          rel="noreferrer"
        >
          Open faucet.solana.com
        </a>
        <Button small variant="secondary" onClick={() => void copy()}>
          {copied ? "Address copied" : "Copy my address"}
        </Button>
      </div>
      {used && !msg && (
        <p className="small muted" style={{ margin: 0 }}>
          {REASONS.not_new} Use the public faucet below.
        </p>
      )}
      <p className="src-line" style={{ margin: 0 }}>
        On the public faucet choose <strong>Devnet</strong> and paste your address. It may ask you
        to sign in.
      </p>
      {msg && (
        <p
          className="small"
          style={{
            margin: 0,
            color: msg.ok ? "var(--color-success)" : "var(--color-warning)",
          }}
          role="status"
        >
          {msg.text}
        </p>
      )}
    </div>
  );
}
