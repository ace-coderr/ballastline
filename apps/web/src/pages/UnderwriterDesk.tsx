import { useWallet } from "@solana/wallet-adapter-react";
import { phoenix } from "../lib/phoenix";
import { useMemo, useState } from "react";
import { ASSETS, fundingEstimate, perpPosition, usdcToRaw, type Asset } from "@ballastline/engine";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Field,
  Notice,
  Spinner,
  Stat,
  sourceLine,
  PageHeader,
} from "../components/ui";
import { getConnection } from "../lib/config";
import { errorMessage, explorerTx, fmtDateTime, fmtNum, fmtRawUsd, fmtUsd } from "../lib/format";
import { useAsync, useNow, usePolling } from "../lib/hooks";
import { usdcBalanceOf } from "../lib/hedge";
import { loadLadders, strikeOf, UNDERLYING_LABEL, type LadderGroup } from "../lib/ladders";
import {
  depositLiquidity,
  loadStakes,
  poolBook,
  unwindStake,
  type LpStake,
} from "../lib/underwrite";
import { notifyBalancesChanged } from "../wallet/useBalances";

export function UnderwriterDesk() {
  const now = useNow(1000);
  const ladders = useAsync(() => loadLadders(getConnection(), { recentSecs: 7 * 86_400 }), []);
  usePolling(ladders.reload, 30_000);
  const [key, setKey] = useState("");

  const live = useMemo(
    () => (ladders.data ?? []).filter((g) => g.expiryTs > now && g.markets.some((m) => m.funded)),
    [ladders.data, now],
  );
  const group = live.find((g) => g.key === key) ?? live[0];

  return (
    <div className="stack">
      <>
        <PageHeader eyebrow="The other side" title="Underwriter desk">
          Every hedge someone buys has an underwriter on the other side: the liquidity in the pools.
          This desk shows what that side looks like across a whole ladder, how it could be offset
          with a Phoenix perp, and lets you add or take back liquidity.
        </PageHeader>
      </>
      <Notice tone="warning" title="Underwriting can lose money.">
        When hedgers win, the pools pay them. You earn nothing from the 2% swap fee: pm-AMM sends it
        to its DAO and to the market creator, not to liquidity providers. Mock USDC on devnet only.
      </Notice>

      {ladders.loading && !ladders.data && <Spinner label="Reading the ladders…" />}
      {ladders.error && <ErrorState message={ladders.error} onRetry={ladders.reload} />}
      {ladders.data && live.length === 0 && (
        <EmptyState title="No live ladder right now">
          Ladders are created on a schedule and expire. You can still take back liquidity from ended
          markets below.
        </EmptyState>
      )}

      {group && (
        <>
          <Card>
            <Field label="Ladder" htmlFor="uw-ladder">
              <select
                id="uw-ladder"
                className="input"
                value={group.key}
                onChange={(e) => setKey(e.target.value)}
              >
                {live.map((g) => (
                  <option key={g.key} value={g.key}>
                    {UNDERLYING_LABEL[g.underlying] ?? g.underlying} · ends{" "}
                    {fmtDateTime(g.expiryTs)}
                  </option>
                ))}
              </select>
            </Field>
          </Card>
          <Book group={group} />
          <Deposit group={group} onDone={ladders.reload} />
        </>
      )}
      <Stakes groups={ladders.data ?? []} onDone={ladders.reload} />
    </div>
  );
}

function Book({ group }: { group: LadderGroup }) {
  const book = useMemo(() => poolBook(group), [group]);
  const nowSec = useNow(60_000);
  const asset = group.underlying as Asset;
  const [leverage, setLeverage] = useState(3);
  const perp = useAsync(async () => {
    const ph = phoenix();
    const sym = ASSETS[asset].phoenixSymbol;
    const [market, mark, funding] = await Promise.all([
      ph.market(sym),
      ph.markPrice(sym),
      ph.fundingHistory(sym),
    ]);
    return { market, mark, funding };
  }, [asset]);

  if (!book)
    return (
      <Notice tone="info">
        This ladder has fewer than two funded pools, so there is no book to show.
      </Notice>
    );

  const days = Math.max((group.expiryTs - nowSec) / 86_400, 1 / 24);
  const offset = perp.data
    ? (() => {
        const m = perp.data.market.value;
        const units = Math.abs(book.deltaUnits);
        if (!(units > 0)) return null;
        const side = book.deltaUnits > 0 ? "short" : "long";
        const lev = Math.min(leverage, m.maxLeverage);
        const pos = perpPosition({
          side,
          units,
          entryPrice: perp.data.mark.value,
          leverage: lev,
          maxLeverage: m.maxLeverage,
          maintenanceFactor: m.maintenancePercent / 100,
          takerFee: m.takerFee,
        });
        return {
          side,
          units,
          lev,
          pos,
          funding: fundingEstimate(perp.data.funding.value, side, pos.notionalUsd, days),
        };
      })()
    : null;

  return (
    <>
      <Card>
        <h2>What the pools would hold at each final price</h2>
        <p className="muted small">
          The pools are worth {fmtUsd(book.markUsd)} today. This shows what they would hold if the
          market ended at each price, from the YES and NO tokens they carry. It is an estimate from
          the reserves last recorded on chain.
        </p>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th className="num">Final price</th>
                <th className="num">Pools would hold</th>
                <th className="num">Change from today</th>
              </tr>
            </thead>
            <tbody>
              {book.points.map((p) => (
                <tr key={p.price}>
                  <td className="num">{fmtUsd(p.price)}</td>
                  <td className="num">{fmtUsd(p.poolValueUsd)}</td>
                  <td
                    className="num"
                    style={{
                      color: p.changeUsd < 0 ? "var(--color-danger)" : "var(--color-success)",
                    }}
                  >
                    {p.changeUsd >= 0 ? "+" : "−"}
                    {fmtUsd(Math.abs(p.changeUsd))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="small">
          Across {fmtUsd(book.lo)} to {fmtUsd(book.hi)} the pools behave like being{" "}
          <strong>
            {book.deltaUnits >= 0 ? "long" : "short"} about {fmtNum(Math.abs(book.deltaUnits), 2)}{" "}
            {ASSETS[asset].quoteUnit}
            {ASSETS[asset].quoteUnit === "SOL" ? "" : "s"}
          </strong>
          . A straight-line view of a stepped payoff, so treat it as a guide.
        </p>
      </Card>

      <Card>
        <h2>Offset with a Phoenix perp (preview only)</h2>
        {perp.loading && !perp.data && <Spinner label="Reading Phoenix…" />}
        {perp.error && <ErrorState message={perp.error} onRetry={perp.reload} />}
        {perp.data && !offset && (
          <p className="muted">The book is flat across this ladder; nothing to offset.</p>
        )}
        {perp.data && offset && (
          <div className="stack">
            <Field
              label="Leverage"
              htmlFor="uw-lev"
              hint={`Phoenix allows up to ${perp.data.market.value.maxLeverage}x on this market.`}
            >
              <select
                id="uw-lev"
                className="input"
                value={leverage}
                onChange={(e) => setLeverage(Number(e.target.value))}
              >
                {[1, 2, 3, 5, 10].map((l) => (
                  <option key={l} value={l}>
                    {l}x
                  </option>
                ))}
              </select>
            </Field>
            <div className="grid cols-3">
              <Stat
                label={`${offset.side === "short" ? "Short" : "Long"} perp`}
                value={`${fmtNum(offset.units, 2)} ${ASSETS[asset].quoteUnit}`}
                source={sourceLine(perp.data.mark.source, perp.data.mark.fetchedAt)}
              />
              <Stat
                label="Notional · margin"
                value={`${fmtUsd(offset.pos.notionalUsd, 0)} · ${fmtUsd(offset.pos.collateralUsd, 0)}`}
                source={`at ${offset.lev}x`}
              />
              <Stat
                label="Liquidation price"
                value={fmtUsd(offset.pos.liquidationPrice)}
                source={`${fmtNum(offset.pos.liquidationDistance * 100, 1)}% from the mark; Phoenix's published margin rules`}
              />
            </div>
            <p className="small muted">
              Entry fee about {fmtUsd(offset.pos.entryFeeUsd)}. Funding to expiry, from the last{" "}
              {perp.data.funding.value.length} hours of real rates: about{" "}
              {fmtUsd(offset.funding.expectedCostUsd)} ({fmtUsd(offset.funding.stressCostUsd)} if
              the worst hourly rate held). An offset swaps a capped, pool-sized risk for a perp that
              can be liquidated, so it is shown for comparison and nothing here places an order.
            </p>
          </div>
        )}
      </Card>
    </>
  );
}

function Deposit({ group, onDone }: { group: LadderGroup; onDone: () => void }) {
  const wallet = useWallet();
  const markets = group.markets.filter((m) => m.funded);
  const [idx, setIdx] = useState(0);
  const [amount, setAmount] = useState("25");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string[] | null>(null);
  const bal = useAsync(
    async () => (wallet.publicKey ? usdcBalanceOf(getConnection(), wallet.publicKey) : null),
    [wallet.publicKey?.toBase58()],
  );
  const m = markets[Math.min(idx, markets.length - 1)];
  const raw = (() => {
    try {
      return usdcToRaw(amount);
    } catch {
      return 0n;
    }
  })();
  if (!m) return null;

  async function run() {
    if (!wallet.publicKey || !m) return;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const sigs = await depositLiquidity(
        getConnection(),
        {
          publicKey: wallet.publicKey,
          signTransaction: wallet.signTransaction as never,
          signAllTransactions: wallet.signAllTransactions as never,
        },
        m,
        raw,
        setMsg,
      );
      setDone(sigs);
      notifyBalancesChanged();
      bal.reload();
      onDone();
    } catch (e) {
      const t = errorMessage(e);
      setError(
        /reject|denied|cancel/i.test(t)
          ? "You declined the request in your wallet. Nothing was deposited."
          : `The deposit did not go through: ${t}`,
      );
    } finally {
      setBusy(false);
      setMsg("");
    }
  }

  return (
    <Card>
      <h2>Add liquidity</h2>
      <div className="grid cols-2">
        <Field
          label="Market"
          htmlFor="uw-market"
          hint={`Chance price ends at or above the strike: ${fmtNum(m.yesPrice * 100, 0)}%`}
        >
          <select
            id="uw-market"
            className="input"
            value={idx}
            onChange={(e) => setIdx(Number(e.target.value))}
          >
            {markets.map((x, i) => (
              <option key={x.rules.pmMarket.toBase58()} value={i}>
                Price at or above {fmtUsd(strikeOf(x))}
              </option>
            ))}
          </select>
        </Field>
        <Field
          label="Amount (mock USDC)"
          htmlFor="uw-amt"
          hint={
            bal.data != null
              ? `You hold ${fmtRawUsd(bal.data)}`
              : "Connect a wallet to see your balance"
          }
        >
          <input
            id="uw-amt"
            className="input"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </Field>
      </div>
      <p className="small muted">
        You can take it back out at any time. If the market has already ended, the stake comes back
        as YES and NO tokens that redeem for USDC; what you get back depends on where the price
        finished.
      </p>
      {!wallet.connected ? (
        <Notice tone="info">Connect a wallet (top right) to deposit.</Notice>
      ) : (
        <Button
          onClick={() => void run()}
          busy={busy}
          disabled={raw <= 0n || (bal.data != null && raw > bal.data)}
        >
          {busy ? msg || "Working…" : `Deposit ${amount || "0"} mock USDC`}
        </Button>
      )}
      {error && <Notice tone="danger">{error}</Notice>}
      {done && (
        <Notice tone="success" title="Deposited.">
          {done.map((s) => (
            <a key={s} className="mono" href={explorerTx(s)} target="_blank" rel="noreferrer">
              {s.slice(0, 16)}…{" "}
            </a>
          ))}
        </Notice>
      )}
    </Card>
  );
}

function Stakes({ groups, onDone }: { groups: LadderGroup[]; onDone: () => void }) {
  const wallet = useWallet();
  const stakes = useAsync<LpStake[]>(
    async () => (wallet.publicKey ? loadStakes(getConnection(), wallet.publicKey, groups) : []),
    [wallet.publicKey?.toBase58(), groups.length],
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState<string | null>(null);
  if (!wallet.connected) return null;

  async function unwind(s: LpStake) {
    if (!wallet.publicKey) return;
    const id = s.market.rules.pmMarket.toBase58();
    setBusy(id);
    setError(null);
    try {
      await unwindStake(
        getConnection(),
        {
          publicKey: wallet.publicKey,
          signTransaction: wallet.signTransaction as never,
          signAllTransactions: wallet.signAllTransactions as never,
        },
        s,
        setMsg,
      );
      notifyBalancesChanged();
      stakes.reload();
      onDone();
    } catch (e) {
      const t = errorMessage(e);
      setError(
        /reject|denied|cancel/i.test(t)
          ? "You declined the request in your wallet."
          : `Could not take the liquidity back: ${t}`,
      );
    } finally {
      setBusy(null);
      setMsg("");
    }
  }

  return (
    <Card>
      <h2>Your liquidity</h2>
      {stakes.loading && !stakes.data && <Spinner label="Reading your positions…" />}
      {stakes.data && stakes.data.length === 0 && (
        <p className="muted">You have no liquidity in recent ladders.</p>
      )}
      {stakes.data && stakes.data.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Market</th>
                <th>Ends</th>
                <th className="num">Deposited</th>
                <th>State</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {stakes.data.map((s) => {
                const id = s.market.rules.pmMarket.toBase58();
                return (
                  <tr key={id}>
                    <td>
                      {s.market.rules.underlying} at or above {fmtUsd(strikeOf(s.market))}
                    </td>
                    <td>{fmtDateTime(s.market.rules.expiryTs)}</td>
                    <td className="num">{fmtRawUsd(s.depositedRaw)}</td>
                    <td>
                      <Badge
                        tone={
                          s.state === "trading"
                            ? "info"
                            : s.state === "ended"
                              ? "warning"
                              : "neutral"
                        }
                      >
                        {s.state}
                      </Badge>
                    </td>
                    <td>
                      <Button
                        small
                        variant="secondary"
                        busy={busy === id}
                        disabled={busy !== null}
                        onClick={() => void unwind(s)}
                      >
                        {busy === id ? msg || "Working…" : "Take back"}
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {error && <Notice tone="danger">{error}</Notice>}
    </Card>
  );
}
