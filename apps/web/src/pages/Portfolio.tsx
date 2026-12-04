import { useWallet } from "@solana/wallet-adapter-react";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Notice,
  Spinner,
  Stat,
  PageHeader,
} from "../components/ui";
import { getConnection } from "../lib/config";
import {
  errorMessage,
  explorerTx,
  fmtDateTime,
  fmtNum,
  fmtPct,
  fmtRawUsd,
  fmtUsd,
} from "../lib/format";
import { useAsync, usePolling } from "../lib/hooks";
import { loadLadders, strikeOf, UNDERLYING_LABEL } from "../lib/ladders";
import {
  buildReports,
  claimAll,
  downloadCsv,
  listReceipts,
  loadPositions,
  positionsCsv,
  reportsCsv,
  type EffectivenessReport,
  type Position,
} from "../lib/portfolio";
import { notifyBalancesChanged } from "../wallet/useBalances";

const STATUS: Record<
  Position["status"],
  { label: string; tone: "info" | "warning" | "success" | "neutral" }
> = {
  open: { label: "Market open", tone: "info" },
  awaiting: { label: "Ended, awaiting settlement", tone: "warning" },
  won: { label: "Won: claim it", tone: "success" },
  lost: { label: "Did not pay", tone: "neutral" },
};

export function Portfolio() {
  const wallet = useWallet();
  const key = wallet.publicKey?.toBase58() ?? "";
  const data = useAsync(async () => {
    if (!wallet.publicKey) return null;
    // Read the ladders once. Reports need every market a receipt refers to, including ones whose
    // tickets are gone after a claim, so the lookup is by market and not by what is still held.
    const groups = await loadLadders(getConnection(), { recentSecs: 30 * 86_400 });
    const positions = await loadPositions(getConnection(), wallet.publicKey, groups);
    const receipts = listReceipts(wallet.publicKey.toBase58());
    const byMarket = new Map(
      groups.flatMap((g) => g.markets).map((m) => [m.rules.pmMarket.toBase58(), m]),
    );
    // Receipts can refer to markets no longer in the recent window; the report needs only known ones.
    const reports = await buildReports(getConnection(), receipts, byMarket);
    return { positions, reports };
  }, [key]);
  usePolling(data.reload, 30_000);

  if (!wallet.connected || !wallet.publicKey) {
    return (
      <div className="stack">
        <PageHeader eyebrow="Your tickets" title="Portfolio" />
        <EmptyState title="Connect a wallet to see your protection">
          Your tickets, what they are worth now, anything you can claim, and how each hedge worked
          out. Use the Connect wallet button at the top right.
        </EmptyState>
      </div>
    );
  }

  const positions = data.data?.positions ?? [];
  const reports = data.data?.reports ?? [];
  const open = positions.filter((p) => p.status === "open" || p.status === "awaiting");
  const markOpen = open.reduce((a, p) => a + p.markUsd, 0);
  const claimable = positions.reduce((a, p) => a + p.claimableRaw, 0n);
  const premiumTotal = reports.reduce((a, r) => a + r.premiumUsd, 0);

  return (
    <div className="stack">
      <>
        <PageHeader eyebrow="Your tickets" title="Portfolio">
          Everything this wallet holds in Ballastline markets, read from Solana devnet.
        </PageHeader>
      </>

      {data.loading && !data.data && <Spinner label="Reading your tickets from devnet…" />}
      {data.error && <ErrorState message={data.error} onRetry={data.reload} />}

      {data.data && (
        <>
          <Card>
            <div className="grid cols-3">
              <Stat
                label="Open tickets, marked to market"
                value={fmtUsd(markOpen)}
                source="Pool-implied value now. Selling would cost pm-AMM's 2% fee plus price impact."
              />
              <Stat
                label="Ready to claim"
                value={fmtRawUsd(claimable)}
                source="Winning tickets pay 1 mock USDC each."
              />
              <Stat
                label="Premium paid (saved receipts)"
                value={fmtUsd(premiumTotal)}
                source={`${reports.length} hedge${reports.length === 1 ? "" : "s"} bought in this browser`}
              />
            </div>
          </Card>

          <ClaimPanel positions={positions} onDone={data.reload} />

          <Card>
            <div className="row between">
              <h2>Your tickets</h2>
              <Button
                variant="secondary"
                small
                disabled={positions.length === 0}
                onClick={() => downloadCsv("ballastline-positions.csv", positionsCsv(positions))}
              >
                Download CSV
              </Button>
            </div>
            {positions.length === 0 ? (
              <p className="muted">
                No tickets yet. <Link to="/hedge">Build a hedge</Link> to buy some.
              </p>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Market</th>
                      <th>Pays if</th>
                      <th className="num">Tickets</th>
                      <th>Status</th>
                      <th className="num">Value now</th>
                      <th className="num">Claimable</th>
                    </tr>
                  </thead>
                  <tbody>
                    {positions.map((p) => (
                      <tr key={`${p.market.rules.pmMarket.toBase58()}-${p.side}`}>
                        <td>
                          {UNDERLYING_LABEL[p.market.rules.underlying]?.split(" (")[0]}{" "}
                          {fmtUsd(strikeOf(p.market))}
                          <div className="src-line">
                            ends {fmtDateTime(p.market.rules.expiryTs)}
                          </div>
                        </td>
                        <td>
                          price ends {p.side === "yes" ? "at or above" : "below"}{" "}
                          {fmtUsd(strikeOf(p.market))}
                        </td>
                        <td className="num">{fmtNum(Number(p.tokensRaw) / 1e6, 2)}</td>
                        <td>
                          <Badge tone={STATUS[p.status].tone}>{STATUS[p.status].label}</Badge>
                          {p.status === "open" && (
                            <div className="src-line">
                              pool says {fmtPct(p.markPerToken)} chance
                            </div>
                          )}
                        </td>
                        <td className="num">{fmtUsd(p.markUsd)}</td>
                        <td className="num">
                          {p.claimableRaw > 0n ? fmtRawUsd(p.claimableRaw) : "-"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Reports reports={reports} />
        </>
      )}
    </div>
  );
}

function ClaimPanel({ positions, onDone }: { positions: Position[]; onDone: () => void }) {
  const wallet = useWallet();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ sigs: string[]; amount: bigint } | null>(null);
  const won = useMemo(() => positions.filter((p) => p.status === "won"), [positions]);
  const total = won.reduce((a, p) => a + p.claimableRaw, 0n);
  if (won.length === 0 && !done) return null;

  async function run() {
    if (!wallet.publicKey) return;
    setBusy(true);
    setError(null);
    try {
      const r = await claimAll(
        getConnection(),
        {
          publicKey: wallet.publicKey,
          signTransaction: wallet.signTransaction as never,
          signAllTransactions: wallet.signAllTransactions as never,
        },
        positions,
        setMsg,
      );
      setDone({ sigs: r.signatures, amount: r.claimedRaw });
      notifyBalancesChanged();
      onDone();
    } catch (e) {
      const m = errorMessage(e);
      setError(
        /reject|denied|cancel/i.test(m)
          ? "You declined the request in your wallet. Nothing was claimed."
          : `The claim did not go through: ${m}`,
      );
    } finally {
      setBusy(false);
      setMsg("");
    }
  }

  return (
    <Card className="fade-in">
      {done ? (
        <>
          <h2>Claimed {fmtRawUsd(done.amount)}</h2>
          <Notice tone="success">The winnings are in your wallet as mock USDC.</Notice>
          <ul>
            {done.sigs.map((s) => (
              <li key={s}>
                <a className="mono" href={explorerTx(s)} target="_blank" rel="noreferrer">
                  {s.slice(0, 20)}…
                </a>{" "}
                on Solana Explorer (devnet)
              </li>
            ))}
          </ul>
        </>
      ) : (
        <>
          <h2>You have winnings to claim</h2>
          <p>
            {won.length} winning ticket{won.length === 1 ? "" : "s"} pay{" "}
            <strong>{fmtRawUsd(total)}</strong> in total, 1 mock USDC per ticket.
          </p>
          {error && <Notice tone="danger">{error}</Notice>}
          <div className="row">
            <Button busy={busy} onClick={run}>
              Claim {fmtRawUsd(total)}
            </Button>
            {busy && <span className="muted small">{msg}</span>}
          </div>
        </>
      )}
    </Card>
  );
}

function Reports({ reports }: { reports: EffectivenessReport[] }) {
  return (
    <Card>
      <div className="row between">
        <h2>Hedge effectiveness</h2>
        <Button
          variant="secondary"
          small
          disabled={reports.length === 0}
          onClick={() => downloadCsv("ballastline-hedge-report.csv", reportsCsv(reports))}
        >
          Download CSV
        </Button>
      </div>
      {reports.length === 0 ? (
        <p className="muted">
          Hedges you buy in this browser appear here with a before-and-after comparison once they
          settle. Tickets bought elsewhere are listed above but have no exposure to compare against.
        </p>
      ) : (
        <div className="stack">
          {reports.map((r) => (
            <div key={r.receipt.id} className="tile">
              <div className="row between">
                <strong>
                  {fmtNum(r.receipt.quantity)} {r.receipt.unit} of {r.receipt.asset}, protected
                  against a price {r.receipt.direction === "cost-rises" ? "rise" : "fall"}
                </strong>
                <Badge tone={r.settled ? "success" : "info"}>
                  {r.settled ? "Settled" : "Not settled yet"}
                </Badge>
              </div>
              <p className="small muted">
                Bought {new Date(r.receipt.boughtAt).toLocaleString()} at {fmtUsd(r.receipt.spot)} (
                {r.receipt.spotSource}). Ends {fmtDateTime(r.receipt.expiryTs)}.
              </p>
              {r.settled &&
              r.referencePrice !== null &&
              r.exposureEffectUsd !== null &&
              r.netUsd !== null ? (
                <div className="table-wrap">
                  <table className="table">
                    <tbody>
                      <tr>
                        <td>Settlement price</td>
                        <td className="num">{fmtUsd(r.referencePrice)}</td>
                      </tr>
                      <tr>
                        <td>What the price move did to your exposure</td>
                        <td className="num">{fmtUsd(r.exposureEffectUsd)}</td>
                      </tr>
                      <tr>
                        <td>
                          Hedge paid out ({r.winners} of {r.tickets} tickets won)
                        </td>
                        <td className="num">{fmtUsd(r.payoutUsd ?? 0)}</td>
                      </tr>
                      <tr>
                        <td>Premium you paid</td>
                        <td className="num">{fmtUsd(-r.premiumUsd)}</td>
                      </tr>
                      <tr>
                        <td>
                          <strong>Result with the hedge</strong>
                        </td>
                        <td className="num">
                          <strong>{fmtUsd(r.netUsd)}</strong>
                        </td>
                      </tr>
                      <tr>
                        <td>Result without a hedge</td>
                        <td className="num">{fmtUsd(r.exposureEffectUsd)}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              ) : r.settled ? (
                <Notice tone="warning">
                  Settled, but the settlement prices are not readable here, so the exposure effect
                  cannot be computed. Premium paid {fmtUsd(r.premiumUsd)}, payout{" "}
                  {fmtUsd(r.payoutUsd ?? 0)}.
                </Notice>
              ) : (
                <p className="small">
                  Premium paid {fmtUsd(r.premiumUsd)}. The comparison appears once all of its
                  markets have settled.
                </p>
              )}
              {r.settled && r.offsetRatio !== null && (
                <p className="small">
                  The payout offset about {fmtPct(Math.min(r.offsetRatio, 1))} of the exposure loss.
                  The premium is the price of that cover.
                </p>
              )}
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
