import { useWallet } from "@solana/wallet-adapter-react";
import { useMemo, useState } from "react";
import { rawToUsdc, type CollectedEvidence, type Outcome } from "@ballastline/engine";
import {
  Badge,
  Button,
  Card,
  Countdown,
  EmptyState,
  ErrorState,
  Notice,
  Spinner,
  PageHeader,
} from "../components/ui";
import { getConnection } from "../lib/config";
import {
  actDispute,
  actFinalize,
  actPropose,
  courtStatus,
  fetchEvidence,
  gatherEvidence,
  loadCourt,
  type CourtMarket,
  type CourtStatus,
  type PublishedEvidence,
} from "../lib/court";
import {
  errorMessage,
  explorerAddr,
  explorerTx,
  fmtDateTime,
  fmtDuration,
  fmtUsd,
  shortAddr,
} from "../lib/format";
import { useAsync, useNow, usePolling } from "../lib/hooks";
import { UNDERLYING_LABEL } from "../lib/ladders";
import { notifyBalancesChanged } from "../wallet/useBalances";

const STATUS: Record<
  CourtStatus,
  { label: string; tone: "neutral" | "success" | "warning" | "danger" | "info" }
> = {
  trading: { label: "Market still open", tone: "info" },
  "awaiting-proposal": { label: "Waiting for a proposal", tone: "warning" },
  "dispute-window": { label: "Dispute window open", tone: "warning" },
  "ready-to-finalize": { label: "Ready to finalize", tone: "success" },
  "needs-resolvers": { label: "Needs the resolver set", tone: "danger" },
  disputed: { label: "Disputed: resolver set decides", tone: "danger" },
  resolved: { label: "Settled", tone: "success" },
  legacy: { label: "Older settlement format", tone: "neutral" },
};

export function SettlementCourt() {
  const court = useAsync(() => loadCourt(getConnection()), []);
  usePolling(court.reload, 20_000);
  const now = useNow(1000);
  const [filter, setFilter] = useState<"active" | "all">("active");

  const rows = useMemo(() => {
    const all = court.data ?? [];
    return filter === "all"
      ? all
      : all.filter((m) => courtStatus(m, now) !== "resolved" || now - m.rules.expiryTs < 3600);
  }, [court.data, filter, now]);

  return (
    <div className="stack">
      <>
        <PageHeader eyebrow="Settlement" title="Settlement court">
          How every market gets its answer. After a market ends, anyone can propose the outcome with
          a cash bond and show their evidence. If nobody disputes it in time, it settles. If someone
          does, or if the price sources do not check out, a published 2-of-3 resolver set decides
          and the wrong side's bond is slashed.
        </PageHeader>
      </>
      <Notice tone="info" title="Be clear about the trust here.">
        In this devnet demo all three resolver keys are controlled by the Ballastline team. The
        settler program can be upgraded by one devnet key. Both are listed in the README. Nothing
        here has been audited.
      </Notice>
      <div className="row">
        <div className="segmented" role="group" aria-label="Filter">
          <button aria-pressed={filter === "active"} onClick={() => setFilter("active")}>
            Active and recent
          </button>
          <button aria-pressed={filter === "all"} onClick={() => setFilter("all")}>
            Last 24 hours
          </button>
        </div>
        <span className="muted small">Read from Solana devnet, refreshed every 20s.</span>
      </div>
      {court.loading && !court.data && <Spinner label="Reading settlements from devnet…" />}
      {court.error && <ErrorState message={court.error} onRetry={court.reload} />}
      {court.data && rows.length === 0 && (
        <EmptyState title="Nothing to settle right now">
          Markets show up here the moment they exist.
        </EmptyState>
      )}
      {rows.map((m) => (
        <MarketCard key={m.rules.pmMarket.toBase58()} m={m} now={now} onChange={court.reload} />
      ))}
    </div>
  );
}

function MarketCard({ m, now, onChange }: { m: CourtMarket; now: number; onChange: () => void }) {
  const status = courtStatus(m, now);
  const st = STATUS[status];
  const [open, setOpen] = useState(status !== "resolved" && status !== "trading");
  const strike = Number(m.rules.strikeE6) / 1e6;
  const s = m.settlement;
  return (
    <Card>
      <div className="row between">
        <div>
          <h2 style={{ marginBottom: 0 }}>
            {UNDERLYING_LABEL[m.rules.underlying]?.split(" (")[0] ?? m.rules.underlying} at or above{" "}
            {fmtUsd(strike)}
          </h2>
          <span className="muted small">
            Ended {fmtDateTime(m.rules.expiryTs)} ·{" "}
            <a
              className="mono"
              href={explorerAddr(m.rules.pmMarket.toBase58())}
              target="_blank"
              rel="noreferrer"
            >
              {shortAddr(m.rules.pmMarket.toBase58())}
            </a>
          </span>
        </div>
        <div className="right">
          <Badge tone={st.tone}>{st.label}</Badge>
          {status === "trading" && (
            <div className="small">
              <Countdown seconds={m.rules.expiryTs - now} /> left
            </div>
          )}
          {status === "dispute-window" && s && (
            <div className="small">
              <Countdown seconds={s.proposedAt + m.rules.disputeWindowSecs - now} /> to dispute
            </div>
          )}
          {status === "resolved" && (
            <div className="small">
              Result:{" "}
              <strong>{m.state.winningSide === 1 ? "YES (at or above)" : "NO (below)"}</strong>
            </div>
          )}
        </div>
      </div>
      {m.rules.sameVenueOnly && (
        <Notice tone="warning" title="Weaker settlement check.">
          Both price sources come from Phoenix, so they are not independent.
        </Notice>
      )}
      <div className="row" style={{ marginTop: "var(--space-3)" }}>
        <Button variant="secondary" small onClick={() => setOpen((o) => !o)}>
          {open ? "Hide details" : "Show details"}
        </Button>
      </div>
      {open && (
        <div className="stack" style={{ marginTop: "var(--space-3)" }}>
          <Rules m={m} />
          {s && <Proposal m={m} />}
          {s && <EvidencePanel m={m} />}
          <Actions m={m} status={status} now={now} onDone={onChange} />
        </div>
      )}
    </Card>
  );
}

function Rules({ m }: { m: CourtMarket }) {
  const r = m.rules;
  return (
    <div className="tile">
      <h3>The rules (fixed when the market was created; nobody can change them)</h3>
      <ul className="small">
        <li>
          Pays YES if the average of two prices at expiry is{" "}
          {r.comparator === "above" ? "at or above" : "below"} {fmtUsd(Number(r.strikeE6) / 1e6)}.
        </li>
        <li>
          Two sources: {r.sources.join(" and ")}. They must agree within {r.toleranceBps / 100}% and
          both be fresh (a price too old at expiry does not count).
        </li>
        <li>
          Dispute window: {fmtDuration(r.disputeWindowSecs)}. Bond: ${rawToUsdc(r.bondAmountRaw)}{" "}
          mock USDC on each side.
        </li>
        <li>
          Resolver set (2 of 3 must sign):{" "}
          {r.resolverSet.map((k) => (
            <a
              key={k.toBase58()}
              className="mono"
              href={explorerAddr(k.toBase58())}
              target="_blank"
              rel="noreferrer"
              style={{ marginRight: 8 }}
            >
              {shortAddr(k.toBase58())}
            </a>
          ))}
        </li>
      </ul>
    </div>
  );
}

function Proposal({ m }: { m: CourtMarket }) {
  const s = m.settlement!;
  return (
    <div className="tile">
      <h3>The proposal</h3>
      <ul className="small">
        <li>
          Proposed <strong>{s.outcome.toUpperCase()}</strong> at {fmtDateTime(s.proposedAt)} by{" "}
          <a
            className="mono"
            href={explorerAddr(s.proposer.toBase58())}
            target="_blank"
            rel="noreferrer"
          >
            {shortAddr(s.proposer.toBase58())}
          </a>
          , posting a ${rawToUsdc(m.rules.bondAmountRaw)} bond.
        </li>
        <li>
          Attested prices: {fmtUsd(Number(s.priceAE6) / 1e6)} and {fmtUsd(Number(s.priceBE6) / 1e6)}
          . Sources agree: <strong>{s.sourcesAgree ? "yes" : "no"}</strong>. Both fresh:{" "}
          <strong>{s.sourcesFresh ? "yes" : "no"}</strong>.
        </li>
        <li>
          Evidence hash:{" "}
          <span className="mono" style={{ wordBreak: "break-all" }}>
            {s.evidenceHashHex}
          </span>
        </li>
        {s.disputer && (
          <li>
            Disputed at {fmtDateTime(s.disputedAt)} by{" "}
            <span className="mono">{shortAddr(s.disputer.toBase58())}</span>, who claims{" "}
            <strong>{s.counterOutcome?.toUpperCase()}</strong> and posted a matching bond.
          </li>
        )}
        <li>Bonds held in escrow now: ${rawToUsdc(m.bondVaultRaw)}.</li>
        <li>
          Status on chain: <strong>{s.status}</strong>.
        </li>
      </ul>
    </div>
  );
}

function EvidencePanel({ m }: { m: CourtMarket }) {
  const ev = useAsync<PublishedEvidence | null>(
    () => fetchEvidence(m),
    [m.rules.pmMarket.toBase58(), m.settlement?.evidenceHashHex],
  );
  if (ev.loading && ev.data === undefined)
    return <Spinner label="Looking for the published evidence…" />;
  if (!ev.data) {
    return (
      <Notice tone="warning" title="Evidence not published.">
        The hash is on chain, but the evidence file was not found at the published location, so you
        cannot check it from here. Anyone can still recompute the hash if they have the file.
      </Notice>
    );
  }
  const e = ev.data;
  return (
    <div className="tile">
      <div className="row between">
        <h3>Evidence behind the proposal</h3>
        <Badge tone={e.matchesChain ? "success" : "danger"}>
          {e.matchesChain ? "Matches the hash on chain" : "DOES NOT match the hash on chain"}
        </Badge>
      </div>
      {"sources" in e.snapshot && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Source</th>
                <th className="num">Price</th>
                <th>Produced at</th>
                <th className="num">Age at expiry</th>
                <th>Counted?</th>
              </tr>
            </thead>
            <tbody>
              {e.snapshot.sources.map((src) => (
                <tr key={src.kind}>
                  <td>
                    <a href={src.url} target="_blank" rel="noreferrer">
                      {src.source}
                    </a>
                  </td>
                  <td className="num">{fmtUsd(Number(src.priceE6) / 1e6, 4)}</td>
                  <td>{new Date(src.asOf).toLocaleTimeString()}</td>
                  <td className="num">
                    {src.ageAtExpirySecs === undefined
                      ? "n/a"
                      : `${src.ageAtExpirySecs >= 0 ? "" : "+"}${fmtDuration(Math.abs(src.ageAtExpirySecs))}${src.ageAtExpirySecs >= 0 ? " before" : " after"}`}
                  </td>
                  <td>
                    {src.counted === undefined ? (
                      <Badge>older format</Badge>
                    ) : (
                      <Badge tone={src.counted ? "success" : "danger"}>
                        {src.counted ? "Counted" : "Not counted"}
                      </Badge>
                    )}
                    {src.reason && <div className="src-line">{src.reason}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="src-line">
        Published by the settle workflow on the <code>evidence</code> branch. The page re-hashes the
        file in your browser and compares it to the value stored on Solana.
      </p>
    </div>
  );
}

function Actions({
  m,
  status,
  now,
  onDone,
}: {
  m: CourtMarket;
  status: CourtStatus;
  now: number;
  onDone: () => void;
}) {
  const wallet = useWallet();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sig, setSig] = useState<string | null>(null);
  const [preview, setPreview] = useState<CollectedEvidence | null>(null);
  const [reason, setReason] = useState("");

  const signing = useMemo(
    () =>
      wallet.publicKey
        ? {
            publicKey: wallet.publicKey,
            signTransaction: wallet.signTransaction as never,
            signAllTransactions: wallet.signAllTransactions as never,
          }
        : null,
    [wallet.publicKey, wallet.signTransaction, wallet.signAllTransactions],
  );

  async function run(fn: () => Promise<string>) {
    setBusy(true);
    setError(null);
    try {
      const s = await fn();
      setSig(s);
      notifyBalancesChanged();
      onDone();
    } catch (e) {
      const msg = errorMessage(e);
      setError(
        /reject|denied|cancel/i.test(msg)
          ? "You declined the request in your wallet. Nothing happened."
          : msg,
      );
    } finally {
      setBusy(false);
    }
  }

  const needWallet =
    !signing &&
    (status === "awaiting-proposal" ||
      status === "dispute-window" ||
      status === "ready-to-finalize");
  const bond = m.rules.bondAmountRaw;

  return (
    <div className="tile">
      <h3>What you can do</h3>
      {needWallet && (
        <Notice tone="info">
          Connect a wallet (top right) to act. Proposing and disputing each need a $
          {rawToUsdc(bond)} mock USDC bond.
        </Notice>
      )}
      {status === "trading" && (
        <p className="muted small">The market has not ended yet. Settlement starts when it does.</p>
      )}
      {status === "resolved" && (
        <p className="muted small">
          This market is settled. Winners claim from the Portfolio (each winning ticket pays 1 mock
          USDC).
        </p>
      )}
      {(status === "disputed" || status === "needs-resolvers") && (
        <Notice tone="warning">
          Only two of the three resolvers can settle this. Their signatures are collected off the
          page; the outcome and who is slashed appear here as soon as they sign. If they never act,
          bonds can be refunded after 7 days and a new proposal made.
        </Notice>
      )}

      {status === "awaiting-proposal" && signing && (
        <div className="stack">
          {!preview ? (
            <Button
              busy={busy}
              onClick={async () => {
                setBusy(true);
                setError(null);
                try {
                  setPreview(await gatherEvidence(getConnection(), m));
                } catch (e) {
                  setError(errorMessage(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              Read the two prices and prepare a proposal
            </Button>
          ) : (
            <>
              <Notice
                tone={preview.sourcesFresh && preview.sourcesAgree ? "success" : "warning"}
                title={`Proposal: ${preview.outcome.toUpperCase()}.`}
              >
                Prices {fmtUsd(Number(preview.priceAE6) / 1e6, 4)} and{" "}
                {fmtUsd(Number(preview.priceBE6) / 1e6, 4)}.{" "}
                {preview.warnings.length === 0
                  ? "Both sources are fresh and agree."
                  : preview.warnings.join(" ")}
              </Notice>
              <p className="small muted">
                Evidence hash <span className="mono">{preview.hashed.hashHex.slice(0, 20)}…</span>.
                The file is not published from this page; the scheduled settle workflow publishes
                its own. You can download this one to share.
              </p>
              <div className="row">
                <Button
                  busy={busy}
                  onClick={() => run(() => actPropose(getConnection(), signing, m, preview))}
                >
                  Post ${rawToUsdc(bond)} bond and propose {preview.outcome.toUpperCase()}
                </Button>
                <a
                  className="btn secondary small"
                  href={`data:application/json;charset=utf-8,${encodeURIComponent(preview.hashed.json)}`}
                  download={`${m.rules.pmMarket.toBase58()}.json`}
                >
                  Download evidence
                </a>
              </div>
            </>
          )}
        </div>
      )}

      {status === "dispute-window" && signing && m.settlement && (
        <div className="stack">
          <p className="small">
            Think the proposal is wrong? Post a matching bond and the opposite outcome. If the
            resolvers side with the proposer you lose your bond, so only dispute with real evidence.
            You have{" "}
            <Countdown seconds={m.settlement.proposedAt + m.rules.disputeWindowSecs - now} /> left.
          </p>
          <div className="field">
            <label htmlFor={`why-${m.rules.pmMarket.toBase58()}`}>
              Why is it wrong? (hashed and stored with your dispute)
            </label>
            <textarea
              id={`why-${m.rules.pmMarket.toBase58()}`}
              className="input"
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
          <Button
            variant="danger"
            busy={busy}
            disabled={reason.trim().length < 10 || m.settlement.proposer.equals(wallet.publicKey!)}
            onClick={() => {
              const c: Outcome = m.settlement!.outcome === "yes" ? "no" : "yes";
              void run(
                async () => (await actDispute(getConnection(), signing, m, c, reason.trim())).sig,
              );
            }}
          >
            Dispute with a ${rawToUsdc(bond)} bond
          </Button>
        </div>
      )}

      {status === "ready-to-finalize" && signing && (
        <Button busy={busy} onClick={() => run(() => actFinalize(getConnection(), signing, m))}>
          Finalize: settle this market now
        </Button>
      )}

      {error && <Notice tone="danger">{error}</Notice>}
      {sig && (
        <Notice tone="success">
          Done.{" "}
          <a href={explorerTx(sig)} target="_blank" rel="noreferrer">
            See the transaction on Solana Explorer
          </a>
          .
        </Notice>
      )}
    </div>
  );
}
