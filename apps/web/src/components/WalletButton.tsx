import { useWallet } from "@solana/wallet-adapter-react";
import { WalletReadyState } from "@solana/wallet-adapter-base";
import { useEffect, useState } from "react";
import { CONFIG } from "../lib/config";
import { fmtNum, shortAddr } from "../lib/format";
import { TestWalletName } from "../wallet/burner";
import { requestMockUsdc, useBalances } from "../wallet/useBalances";
import { Button, Notice } from "./ui";

const INSTALL: Record<string, string> = {
  Phantom: "https://phantom.app/download",
  Solflare: "https://solflare.com/download",
};

export function WalletButton() {
  const { wallets, wallet, select, connect, disconnect, publicKey, connected, connecting } =
    useWallet();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [faucetMsg, setFaucetMsg] = useState<{ ok: boolean; message: string } | null>(null);
  const [faucetBusy, setFaucetBusy] = useState(false);
  const bal = useBalances();

  // After choosing a wallet, connect once the adapter is selected. The provider attaches its
  // listeners to a newly selected adapter in an effect that runs after this component's effects,
  // so connecting in the same commit lets the adapter announce itself to nobody (the first click
  // on a fresh browser selected the wallet but never connected). Connect one tick later.
  useEffect(() => {
    if (!pending || !wallet || connected || connecting) return;
    setPending(false);
    setTimeout(() => {
      connect()
        .then(() => setOpen(false))
        .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
    }, 0);
  }, [pending, wallet, connected, connecting, connect]);

  if (!connected || !publicKey) {
    return (
      <>
        <Button
          small
          busy={connecting}
          onClick={() => {
            setError(null);
            setOpen(true);
          }}
        >
          Connect wallet
        </Button>
        {open && (
          <div
            className="modal-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label="Connect a wallet"
            onClick={() => setOpen(false)}
          >
            <div className="modal card" onClick={(e) => e.stopPropagation()}>
              <h2>Connect a wallet</h2>
              <p className="muted small">
                Ballastline runs on Solana <strong>devnet</strong> with mock USDC. Set your wallet
                to Devnet before approving anything.
              </p>
              <div className="stack">
                {wallets.map((w) => {
                  const ready =
                    w.readyState === WalletReadyState.Installed ||
                    w.readyState === WalletReadyState.Loadable;
                  const isTest = w.adapter.name === TestWalletName;
                  return (
                    <div key={w.adapter.name} className="row between wallet-row">
                      <span className="row">
                        <img src={w.adapter.icon} alt="" width={28} height={28} />
                        <span>
                          <strong>{w.adapter.name}</strong>
                          {isTest && (
                            <span className="muted small" style={{ display: "block" }}>
                              A throwaway key kept in this browser. Devnet only; never send real
                              funds to it.
                            </span>
                          )}
                        </span>
                      </span>
                      {ready ? (
                        <Button
                          small
                          variant="secondary"
                          onClick={() => {
                            setError(null);
                            select(w.adapter.name);
                            setPending(true);
                          }}
                        >
                          Connect
                        </Button>
                      ) : (
                        <a
                          className="btn secondary small"
                          href={INSTALL[w.adapter.name] ?? w.adapter.url}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Get it
                        </a>
                      )}
                    </div>
                  );
                })}
              </div>
              {error && <Notice tone="danger">{error}</Notice>}
              <div className="row" style={{ marginTop: "var(--space-4)" }}>
                <Button variant="secondary" small onClick={() => setOpen(false)}>
                  Cancel
                </Button>
              </div>
            </div>
          </div>
        )}
      </>
    );
  }

  return (
    <div className="wallet-menu">
      <button
        className="wallet-pill"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label={`Wallet ${shortAddr(publicKey.toBase58())} on Devnet`}
      >
        <span className="mono">{shortAddr(publicKey.toBase58())}</span>
        <span className="tag-devnet">Devnet</span>
      </button>
      {open && (
        <div className="wallet-pop card">
          <div className="small muted">{wallet?.adapter.name}</div>
          <div className="mono small" style={{ wordBreak: "break-all" }}>
            {publicKey.toBase58()}
          </div>
          <div className="row between small" style={{ marginTop: "var(--space-3)" }}>
            <span>Devnet SOL (fees and rent)</span>
            <strong>{bal.sol !== null ? bal.sol.toFixed(3) : "…"}</strong>
          </div>
          <div className="row between small">
            <span>Mock USDC</span>
            <strong>{bal.usdc !== null ? fmtNum(Number(bal.usdc)) : "…"}</strong>
          </div>
          {bal.sol !== null && bal.sol < 0.05 && (
            <Notice tone="warning">
              You need a little devnet SOL (about 0.05) for fees. Get some at{" "}
              <a href={CONFIG.solFaucet} target="_blank" rel="noreferrer">
                faucet.solana.com
              </a>{" "}
              (choose Devnet) and paste your address above.
            </Notice>
          )}
          <div className="stack" style={{ marginTop: "var(--space-3)" }}>
            <Button
              small
              busy={faucetBusy}
              onClick={async () => {
                setFaucetBusy(true);
                setFaucetMsg(await requestMockUsdc(publicKey.toBase58()));
                setFaucetBusy(false);
              }}
            >
              Get 1,000 mock USDC
            </Button>
            {faucetMsg && (
              <Notice tone={faucetMsg.ok ? "success" : "warning"}>{faucetMsg.message}</Notice>
            )}
            <Button
              small
              variant="secondary"
              onClick={() => {
                void disconnect();
                setOpen(false);
              }}
            >
              Disconnect
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
