import { useState } from "react";
import { Link } from "react-router-dom";
import { AnimatedNumber } from "../components/AnimatedNumber";
import { Ballast, type PillSpec } from "../components/Ballast";
import { CandleChart } from "../components/CandleChart";
import { Badge, Card, Segmented, Spinner } from "../components/ui";
import { CONFIG, getConnection } from "../lib/config";
import { fmtIso, fmtPct, fmtUsd } from "../lib/format";
import { useAsync, useNow, usePolling } from "../lib/hooks";
import { loadChainStats, loadCloses, loadMarks, loadPerpSample } from "../lib/home";
import { useSeen } from "../lib/reveal";
import { nextPlanned, plannedShort, usePlanned } from "../lib/schedule";

const CHART_ASSETS = [
  { value: "SOL", label: "SOL" },
  { value: "GOLD", label: "Gold" },
  { value: "WTIOIL", label: "WTI" },
] as const;

const FAQ: { q: string; a: string }[] = [
  {
    q: "What is the most I can lose?",
    a: "What you pay for the tickets, shown before you buy and fixed once you do. There is no margin and no liquidation. The cost includes pm-AMM's 2% swap fee, and a large order can cost more than the quoted chance because the pools are small (the Hedge page shows that price impact).",
  },
  {
    q: "Is this real money?",
    a: "No. Everything runs on Solana devnet with pm-AMM's mock USDC. The only mainnet access is read-only Phoenix and Pyth price data.",
  },
  {
    q: "Who decides who won?",
    a: "A program we wrote, the settler, is the authority of every market. After expiry anyone can propose the outcome with a bond and a hash of published evidence from two independent price sources. If nobody disputes it, it settles. A dispute, disagreeing sources or a stale price goes to a 2-of-3 resolver set. In this demo all three resolvers and the upgrade key are held by the team, and that is stated on the settlement page and in the audit.",
  },
  {
    q: "What if no ladder is live when I look?",
    a: "Ladders expire, so sometimes none is open for an asset. Every page and the agent API then say so plainly instead of failing, and the Markets page shows what is coming up.",
  },
  {
    q: "Is it a perfect hedge?",
    a: "No. The payout rises in steps, the hedge stops growing beyond the outer strike, and diesel is not crude oil: the fuel hedge settles on WTI and assumes a ratio you can change. Each of these is shown next to your numbers.",
  },
  {
    q: "Do liquidity providers earn fees?",
    a: "Not on pm-AMM: the swap fee goes to its DAO and the market creator. Underwriting can lose money, and the Underwrite page says so.",
  },
  {
    q: "Is this financial advice?",
    a: "No. It is a devnet demonstration. Event contracts may be restricted where you live. Ballastline has not been independently audited; the self-audit lists what we found and what is still open.",
  },
];

export function Home() {
  const marks = useAsync(loadMarks, []);
  const chain = useAsync(() => loadChainStats(getConnection()), []);
  const perp = useAsync(loadPerpSample, []);
  usePolling(marks.reload, 60_000);
  usePolling(chain.reload, 90_000);
  const [sym, setSym] = useState<(typeof CHART_ASSETS)[number]["value"]>("SOL");
  const closes = useAsync(() => loadCloses(sym), [sym]);
  const [liveRef, liveSeen] = useSeen<HTMLDivElement>();
  const planned = usePlanned();
  const nowSec = useNow(60_000);

  const m = (s: string) => marks.data?.find((x) => x.symbol === s);
  const pill = (symbol: string, label: string): PillSpec | null => {
    const x = m(symbol);
    return x
      ? {
          key: symbol,
          label,
          value: fmtUsd(x.price, x.price < 100 ? 2 : 0),
          title: `${x.source}, read ${fmtIso(x.fetchedAt)}`,
        }
      : null;
  };
  const pills: PillSpec[] = [
    pill("SOL", "SOL"),
    pill("GOLD", "Gold"),
    pill("WTIOIL", "WTI"),
    chain.data
      ? {
          key: "ladders",
          label: "Live ladders",
          value: String(chain.data.liveLadders),
          title: `On-chain: Ballastline settler and pm-AMM on Solana devnet, read ${fmtIso(chain.data.readAt)}`,
        }
      : null,
  ].filter((p): p is PillSpec => p !== null);

  const c = chain.data;
  const chainTitle = c ? `On-chain, Solana devnet, read ${fmtIso(c.readAt)}` : "";

  return (
    <div className="stack">
      <section className="hero-home">
        <div className="fade-in">
          <p className="eyebrow">Capped-loss hedging · Solana devnet</p>
          <h1>Know the most a price move can cost you.</h1>
          <p className="lead">
            Fuel, gold, copper or SOL: say what you carry and Ballastline turns it into a few
            prediction-market tickets. What you pay is the most you can lose. Nothing can be
            liquidated.
          </p>
          <div className="row">
            <Link className="btn" to="/hedge">
              Build a hedge
            </Link>
            <Link className="btn secondary" to="/markets">
              See live markets
            </Link>
          </div>
        </div>
        <Ballast pills={pills} />
      </section>

      <div className="stats-strip" ref={liveRef} aria-label="Live figures">
        <Stat
          label="Live ladders"
          note={
            c && c.liveLadders === 0 ? plannedShort(nextPlanned(planned, nowSec * 1000)) : undefined
          }
          title={chainTitle}
          loading={chain.loading && !c}
          value={c && <AnimatedNumber value={c.liveLadders} />}
        />
        <Stat
          label="Markets created"
          title={chainTitle}
          loading={chain.loading && !c}
          value={c && <AnimatedNumber value={c.markets} />}
        />
        <Stat
          label="Markets settled"
          title={chainTitle}
          loading={chain.loading && !c}
          value={c && <AnimatedNumber value={c.settled} />}
        />
        <Stat
          label="Tickets issued (face value)"
          title={`YES and NO tokens outstanding across all markets at $1 each. ${chainTitle}`}
          loading={chain.loading && !c}
          value={c && <AnimatedNumber value={c.issuedFaceUsd} format={(n) => fmtUsd(n, 0)} />}
        />
        <Stat
          label="SOL mark"
          title={m("SOL") ? `${m("SOL")!.source}, read ${fmtIso(m("SOL")!.fetchedAt)}` : ""}
          loading={marks.loading && !marks.data}
          value={
            m("SOL") && <AnimatedNumber value={m("SOL")!.price} format={(n) => fmtUsd(n, 2)} />
          }
        />
      </div>
      <p className="src-line" style={{ textAlign: "center" }}>
        {liveSeen && c ? "Read live from Solana devnet and Phoenix. " : ""}Hover any figure for its
        source and time.
      </p>

      <div className="section-title reveal-title">
        <p className="eyebrow">How it works</p>
        <h2>From a number on your invoice to a hedge with a ceiling.</h2>
      </div>
      <div className="grid cols-3">
        {[
          [
            "Say what you carry",
            "5,000 litres of diesel a month, 500 grams of gold, 200 SOL of income. We convert to market units at the live Phoenix price and show a typical swing from real history.",
          ],
          [
            "See your hedge",
            "A solver picks a few strikes on a live ladder of yes/no markets and sizes tickets so they pay more the further the price moves against you. You see the maximum cost, where it pays, and what stays uncovered.",
          ],
          [
            "Buy, then claim",
            "Tickets are shares in PREDICT pm-AMM markets. After expiry the settler resolves the market through a bonded, disputable process, and winning tickets pay 1 mock USDC each.",
          ],
        ].map(([t, d], i) => (
          <Card key={t} className="step-card lift">
            <div className="num">{i + 1}</div>
            <h3>{t}</h3>
            <p className="muted small">{d}</p>
          </Card>
        ))}
      </div>

      <div className="grid cols-2" style={{ marginTop: "var(--space-5)" }}>
        <Card className="lift">
          <p className="eyebrow">Why not just a perp?</p>
          <h2>A perp can be liquidated before you are proved right.</h2>
          {perp.loading && !perp.data && <Spinner label="Reading Phoenix history…" />}
          {perp.error && <p className="muted small">Phoenix history is unavailable right now.</p>}
          {perp.data && (
            <div className="stack">
              <div className="grid cols-2">
                <div
                  className="panel"
                  title={`${perp.data.sources.candles.source}, read ${fmtIso(perp.data.sources.candles.fetchedAt)}`}
                >
                  <div className="stat-panel-n" style={{ fontSize: "2rem", fontWeight: 650 }}>
                    <AnimatedNumber
                      value={perp.data.liquidatedFraction * 100}
                      format={(n) => `${n.toFixed(0)}%`}
                    />
                  </div>
                  <div className="muted small">
                    of {perp.data.horizonDays}-day windows would have liquidated a{" "}
                    {perp.data.leverage}x long on SOL (liquidated by a{" "}
                    {fmtPct(perp.data.liquidationDistance, 0)} move)
                  </div>
                </div>
                <div
                  className="panel"
                  title={`${perp.data.sources.funding.source}, read ${fmtIso(perp.data.sources.funding.fetchedAt)}`}
                >
                  <div style={{ fontSize: "2rem", fontWeight: 650 }}>
                    {fmtUsd(perp.data.fundingStressUsdPer1000, 2)}
                  </div>
                  <div className="muted small">
                    worst-case funding on $1,000 held {perp.data.horizonDays} days, from Phoenix's
                    real hourly rates
                  </div>
                </div>
              </div>
              <p className="src-line">
                {perp.data.windows.toLocaleString("en-US")} rolling windows since{" "}
                {perp.data.firstCandle.slice(0, 10)} from Phoenix's own 4-hour candles. A ticket has
                no liquidation price and a fixed cost.
              </p>
            </div>
          )}
          <Link className="btn secondary small" to="/perp">
            Open the perp lens
          </Link>
          <p className="src-line" style={{ marginTop: "var(--space-3)" }}>
            Why this matters: on 10 October 2025 about $19.16 billion of leveraged crypto positions
            were liquidated across roughly 1.63 million traders (source: CoinGlass).
          </p>
        </Card>

        <Card className="lift">
          <p className="eyebrow">Settlement you can check</p>
          <h2>Two sources, a bond, a dispute window, a published hash.</h2>
          {chain.loading && !c && <Spinner label="Reading settlements…" />}
          {c && (
            <div className="stack">
              <div className="row">
                <Badge tone="success">{c.finalized} finalised</Badge>
                <Badge tone="info">{c.escalated} resolved by the 2-of-3 resolvers</Badge>
              </div>
              {c.latest ? (
                <div className="panel small">
                  Latest: <strong>{c.latest.asset}</strong> at or above {fmtUsd(c.latest.strike)}{" "}
                  settled <strong>{c.latest.outcome.toUpperCase()}</strong> from two sources,{" "}
                  {fmtUsd(c.latest.priceA)} and {fmtUsd(c.latest.priceB)}, both{" "}
                  {c.latest.fresh ? "fresh" : "not fresh"} at expiry. Every price carries its age,
                  and the proposal carries the evidence hash.
                </div>
              ) : (
                <p className="muted small">No market has finalised yet on this deployment.</p>
              )}
            </div>
          )}
          <p className="muted small">
            The resolvers and the upgrade key are held by the team in this demo. That is a stated
            limit, not a hidden one.
          </p>
          <Link className="btn secondary small" to="/court">
            Open the settlement court
          </Link>
        </Card>
      </div>

      <div className="grid cols-2" style={{ marginTop: "var(--space-5)" }}>
        <Card className="lift">
          <p className="eyebrow">For agents</p>
          <h2>The same desk, as an MCP server.</h2>
          <p className="muted">
            Eight tools: profile an exposure, read ladders, price a hedge, build unsigned
            transactions, check settlement. The two priced answers cost 0.01 mock USDC per call
            through x402, and a failed call is not charged.
          </p>
          <pre className="code">{`${CONFIG.api}/mcp`}</pre>
          <Link className="btn secondary small" to="/agents">
            Agent access
          </Link>
        </Card>
        <Card className="lift">
          <div className="row between">
            <div>
              <p className="eyebrow">Real data</p>
              <h2>Phoenix daily marks, last 120 days.</h2>
            </div>
            <Segmented
              label="Asset"
              value={sym}
              onChange={setSym}
              options={CHART_ASSETS.map((a) => ({ value: a.value, label: a.label }))}
            />
          </div>
          {closes.loading && !closes.data && <Spinner label="Reading candles…" />}
          {closes.error && <p className="muted small">Candles are unavailable right now.</p>}
          {closes.data && (
            <>
              <CandleChart key={sym} candles={closes.data.value} label={sym} />
              <p className="src-line">
                {closes.data.source}, read {fmtIso(closes.data.fetchedAt)}.
              </p>
            </>
          )}
        </Card>
      </div>

      <div className="section-title">
        <p className="eyebrow">Honest answers</p>
        <h2>What it is, and what it is not.</h2>
      </div>
      <Card className="faq">
        {FAQ.map((f) => (
          <details key={f.q}>
            <summary>{f.q}</summary>
            <p>{f.a}</p>
          </details>
        ))}
      </Card>

      <Card className="cta">
        <p className="eyebrow" style={{ marginInline: "auto" }}>
          Try it on devnet
        </p>
        <h2>Put a ceiling on your next price move.</h2>
        <p className="muted">It takes one approval and costs mock USDC.</p>
        <div className="row">
          <Link className="btn" to="/hedge">
            Build a hedge
          </Link>
          <Link className="btn secondary" to="/exposure">
            Work out your exposure first
          </Link>
        </div>
      </Card>
    </div>
  );
}

function Stat({
  label,
  value,
  title,
  loading,
  note,
}: {
  label: string;
  value: React.ReactNode;
  title: string;
  loading: boolean;
  note?: string | undefined;
}) {
  return (
    <div className="stat-panel" title={title}>
      <div className="n">{loading ? <span className="skeleton" /> : (value ?? "n/a")}</div>
      <div className="k">{label}</div>
      {note && <div className="k note">{note}</div>}
    </div>
  );
}
