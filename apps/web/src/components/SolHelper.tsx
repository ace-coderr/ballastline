import { useState } from "react";
import { CONFIG } from "../lib/config";
import { useAsync } from "../lib/hooks";
import { notifyBalancesChanged } from "../wallet/useBalances";
import { Button } from "./ui";

interface Health {
  drip?: string;
}

/**
 * "Get devnet SOL": why it is needed, a link to the public faucet, a copy-address button, and a
 * one-click drip when the project's capped drip is switched on. Shown wherever someone with no SOL
 * would otherwise be stuck.
 */
export function SolHelper({ address }: { address: string }) {
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const health = useAsync<Health>(async () => {
    const r = await fetch(`${CONFIG.api}/api/health`);
    return r.ok ? ((await r.json()) as Health) : {};
  }, []);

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
      const j = (await r.json()) as { ok?: boolean; sol?: number; message?: string };
      if (j.ok) {
        setMsg({ ok: true, text: `Sent ${j.sol} devnet SOL. It arrives in a few seconds.` });
        notifyBalancesChanged();
        setTimeout(notifyBalancesChanged, 4000);
        setTimeout(notifyBalancesChanged, 10_000);
      } else setMsg({ ok: false, text: j.message ?? "The drip did not go through." });
    } catch {
      setMsg({ ok: false, text: "Could not reach the drip. Use the public faucet instead." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <p className="small" style={{ margin: 0 }}>
        Devnet SOL pays the network fee for each transaction (about 0.05 is plenty). It is free and
        has no value.
      </p>
      <div className="row">
        {health.data?.drip === "enabled" && (
          <Button small busy={busy} onClick={() => void drip()}>
            Get 0.05 devnet SOL
          </Button>
        )}
        <a className="btn secondary small" href={CONFIG.solFaucet} target="_blank" rel="noreferrer">
          Open faucet.solana.com
        </a>
        <Button small variant="secondary" onClick={() => void copy()}>
          {copied ? "Address copied" : "Copy my address"}
        </Button>
      </div>
      <p className="src-line" style={{ margin: 0 }}>
        On the faucet, choose <strong>Devnet</strong> and paste your address. It may ask you to sign
        in.
      </p>
      {msg && (
        <p
          className="small"
          style={{ margin: 0, color: msg.ok ? "var(--color-success)" : "var(--color-warning)" }}
        >
          {msg.text}
        </p>
      )}
    </div>
  );
}
