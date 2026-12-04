import { useMemo } from "react";
import { phoenix } from "../lib/phoenix";
import { Link } from "react-router-dom";
import {
  impliedDistribution,
  PHOENIX_SYMBOL,
  poolValueUsd,
  type Underlying,
} from "@ballastline/engine";
import {
  Badge,
  Card,
  Countdown,
  EmptyState,
  ErrorState,
  Notice,
  Spinner,
  sourceLine,
  PageHeader,
} from "../components/ui";
import { getConnection } from "../lib/config";
import { explorerAddr, fmtDateTime, fmtPct, fmtUsd, shortAddr } from "../lib/format";
import { useAsync, useNow, usePolling } from "../lib/hooks";
import { nextPlanned, plannedMessage, usePlanned } from "../lib/schedule";
import { loadLadders, strikeOf, UNDERLYING_LABEL, type LadderGroup } from "../lib/ladders";

export function LadderMarkets() {
  const ladders = useAsync(() => loadLadders(getConnection()), []);
  usePolling(ladders.reload, 20_000);
  const now = useNow(1000);
  const planned = usePlanned();

  const { live, ended } = useMemo(() => {
    const all = (ladders.data ?? []).filter((g) => g.markets.some((m) => m.funded));
    return {
      live: all.filter((g) => g.expiryTs > now).sort((a, b) => a.expiryTs - b.expiryTs),
      ended: all.filter((g) => g.expiryTs <= now).slice(0, 6),
    };
  }, [ladders.data, now]);

  return (
    <div className="stack">
      <>
        <PageHeader eyebrow="Live markets" title="Ladder markets">
          Each ladder is a row of yes/no markets on the same price, at different strike levels. The
          chance shown is what the pool currently implies, read live from the PREDICT pm-AMM on
          Solana devnet.
        </PageHeader>
      </>
      {ladders.loading && !ladders.data && <Spinner label="Reading markets from Solana devnet…" />}
      {ladders.error && <ErrorState message={ladders.error} onRetry={ladders.reload} />}
      {ladders.data && live.length === 0 && (
        <EmptyState title="No ladders are live right now">
          {plannedMessage(nextPlanned(planned, now * 1000))} Ladders appear here as soon as they are
          funded.
        </EmptyState>
      )}
      {live.map((g) => (
        <LadderCard key={g.key} g={g} now={now} />
      ))}
      {ended.length > 0 && (
        <>
          <h2>Recently ended</h2>
          {ended.map((g) => (
            <LadderCard key={g.key} g={g} now={now} />
          ))}
        </>
      )}
    </div>
  );
}

function LadderCard({ g, now }: { g: LadderGroup; now: number }) {
  const live = g.expiryTs > now;
  const funded = g.markets.filter((m) => m.funded);
  const sym = PHOENIX_SYMBOL[g.underlying as Underlying];
  const price = useAsync(
    () => (sym ? phoenix().markPrice(sym) : Promise.reject(new Error("unsupported"))),
    [g.underlying],
  );
  const dist = useMemo(
    () =>
      funded.length >= 2
        ? impliedDistribution(funded.map((m) => ({ strike: strikeOf(m), probAbove: m.yesPrice })))
        : null,
    [funded],
  );
  const sameVenue = g.markets.some((m) => m.rules.sameVenueOnly);
  return (
    <Card>
      <div className="row between">
        <div>
          <h2 style={{ marginBottom: 0 }}>{UNDERLYING_LABEL[g.underlying] ?? g.underlying}</h2>
          <span className="muted small">
            Ends {fmtDateTime(g.expiryTs)}{" "}
            {live ? (
              <>
                (in <Countdown seconds={g.expiryTs - now} />)
              </>
            ) : (
              "(ended)"
            )}
          </span>
        </div>
        <div className="right">
          {live ? <Badge tone="success">Live</Badge> : <Badge>Ended</Badge>}
          <div className="stat">
            <div className="value" style={{ fontSize: "var(--font-size-xl)" }}>
              {price.data ? fmtUsd(price.data.value) : "…"}
            </div>
            {price.data && (
              <div className="src">{sourceLine(price.data.source, price.data.fetchedAt)}</div>
            )}
          </div>
        </div>
      </div>
      {sameVenue && (
        <Notice tone="warning" title="Weaker settlement check.">
          This market settles on two prices that both come from Phoenix, so they are not independent
          of each other.
        </Notice>
      )}
      <div className="table-wrap" style={{ marginTop: "var(--space-3)" }}>
        <table className="table">
          <thead>
            <tr>
              <th>Price ends at or above</th>
              <th style={{ minWidth: 220 }}>Chance (live pool price)</th>
              <th className="num">Tradable liquidity</th>
              <th>Market</th>
            </tr>
          </thead>
          <tbody>
            {g.markets.map((m) => (
              <tr key={m.rules.pmMarket.toBase58()}>
                <td>{fmtUsd(strikeOf(m))}</td>
                <td>
                  {m.funded ? (
                    <div className="rung-bar" style={{ gridTemplateColumns: "1fr 52px" }}>
                      <div className="bar-track" aria-hidden>
                        <div className="bar-fill" style={{ width: `${m.yesPrice * 100}%` }} />
                      </div>
                      <span>{fmtPct(m.yesPrice)}</span>
                    </div>
                  ) : (
                    <span className="muted">no liquidity</span>
                  )}
                </td>
                <td className="num">{m.funded ? fmtUsd(poolValueUsd(m.state)) : "-"}</td>
                <td>
                  <a
                    href={explorerAddr(m.rules.pmMarket.toBase58())}
                    target="_blank"
                    rel="noreferrer"
                    className="mono"
                  >
                    {shortAddr(m.rules.pmMarket.toBase58())}
                  </a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="src-line">
        Pool prices read from Solana devnet at {new Date(g.loadedAt).toLocaleTimeString()}.
        Settlement: {g.markets[0]?.rules.sources.join(" + ")}, tolerance{" "}
        {(g.markets[0]?.rules.toleranceBps ?? 0) / 100}%, {g.markets[0]?.rules.disputeWindowSecs}s
        dispute window.
      </p>
      {dist && (
        <>
          <h3>Where the market thinks the price will end</h3>
          <DistributionChart dist={dist} />
          <p className="src-line">
            Derived from the chances above: the gap between neighbouring strikes is the chance of
            landing between them.
            {dist.adjustedRungs > 0 &&
              ` ${dist.adjustedRungs} noisy quote(s) were smoothed so chances never rise with price.`}
            {dist.median !== null && ` Median about ${fmtUsd(dist.median)}.`}
          </p>
        </>
      )}
      <div className="row">
        {live && (
          <Link className="btn small" to="/hedge">
            Protect against this ladder
          </Link>
        )}
        <Link className="btn secondary small" to="/court">
          See settlement
        </Link>
      </div>
    </Card>
  );
}

function DistributionChart({
  dist,
}: {
  dist: NonNullable<ReturnType<typeof impliedDistribution>>;
}) {
  const max = Math.max(...dist.bins.map((b) => b.probability), 0.01);
  return (
    <div className="stack" role="img" aria-label="Implied price distribution">
      {dist.bins.map((b, i) => (
        <div className="rung-bar" key={i}>
          <span className="muted">
            {b.from === null
              ? `below ${fmtUsd(b.to!)}`
              : b.to === null
                ? `${fmtUsd(b.from)}+`
                : `${fmtUsd(b.from)}-${fmtUsd(b.to)}`}
          </span>
          <div className="bar-track">
            <div className="bar-fill" style={{ width: `${(b.probability / max) * 100}%` }} />
          </div>
          <span>{fmtPct(b.probability)}</span>
        </div>
      ))}
    </div>
  );
}
