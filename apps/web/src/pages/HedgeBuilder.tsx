import { useWallet } from "@solana/wallet-adapter-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  ASSETS,
  IMPACT_CONFIRM,
  IMPACT_LIMIT,
  IMPACT_WARN,
  ticketPriceImpact,
  type Asset,
  type Direction,
} from "@ballastline/engine";
import {
  Badge,
  Button,
  Card,
  ErrorState,
  Field,
  Notice,
  Segmented,
  Spinner,
  Stat,
  sourceLine,
  PageHeader,
} from "../components/ui";
import { PayoffChart } from "../components/PayoffChart";
import { CONFIG, getConnection } from "../lib/config";
import {
  errorMessage,
  explorerTx,
  fmtDuration,
  fmtNum,
  fmtPct,
  fmtRawUsd,
  fmtUsd,
  fmtDateTime,
} from "../lib/format";
import {
  HedgeError,
  planHedge,
  PartialPurchaseError,
  purchaseHedge,
  finishPurchase,
  inspectPurchase,
  loadIntent,
  clearIntent,
  type PurchaseIntent,
  type ResumeStatus,
  type HedgePlan,
  type PurchaseResult,
  type SizeInput,
} from "../lib/hedge";
import { SolHelper } from "../components/SolHelper";
import { UsdcFallback } from "../components/UsdcFallback";
import { useAsync, useNow, usePolling } from "../lib/hooks";
import { nextPlanned, plannedMessage, usePlanned } from "../lib/schedule";
import { loadLadders, type LadderGroup } from "../lib/ladders";
import { saveReceipt } from "../lib/portfolio";
import { notifyBalancesChanged, requestMockUsdc, useBalances } from "../wallet/useBalances";

const ASSET_OPTIONS: { value: Asset; label: string; defaultDirection: Direction; blurb: string }[] =
  [
    {
      value: "WTI",
      label: "Fuel (diesel, hedged with WTI crude)",
      defaultDirection: "cost-rises",
      blurb: "For fleets and generators that burn diesel.",
    },
    {
      value: "GOLD",
      label: "Gold",
      defaultDirection: "value-falls",
      blurb: "For jewellers and anyone holding bullion.",
    },
    {
      value: "COPPER",
      label: "Copper",
      defaultDirection: "cost-rises",
      blurb: "For contractors and manufacturers buying copper.",
    },
    {
      value: "SOL",
      label: "SOL",
      defaultDirection: "value-falls",
      blurb: "For income or treasury held in SOL.",
    },
  ];

export function HedgeBuilder() {
  // The Exposure Profiler links here with the exposure already filled in.
  const [params] = useSearchParams();
  const fromProfile = params.get("asset") !== null;
  const startAsset = (ASSET_OPTIONS.find((a) => a.value === params.get("asset"))?.value ??
    "SOL") as Asset;
  const [asset, setAssetState] = useState<Asset>(startAsset);
  const spec = ASSETS[asset];
  const [unit, setUnit] = useState(
    params.get("unit") && ASSETS[startAsset].units[params.get("unit")!]
      ? params.get("unit")!
      : ASSETS[startAsset].defaultUnit,
  );
  const [quantity, setQuantity] = useState(params.get("qty") ?? "20");
  const [direction, setDirection] = useState<Direction>(
    (params.get("dir") as Direction | null) ??
      ASSET_OPTIONS.find((a) => a.value === startAsset)!.defaultDirection,
  );
  const [sizeKind, setSizeKind] = useState<"coverage" | "budget">("coverage");
  const [coveragePct, setCoveragePct] = useState(100);
  const [budget, setBudget] = useState("5");
  const [groupKey, setGroupKey] = useState<string>("");
  const userPicked = useRef(fromProfile);

  const now = useNow(1000);
  const planned = usePlanned();
  // One read of every live ladder; assets without one are labelled in the picker.
  const ladders = useAsync(() => loadLadders(getConnection(), { recentSecs: 0 }), []);
  usePolling(ladders.reload, 30_000);

  const liveGroups = useMemo<LadderGroup[]>(
    () =>
      (ladders.data ?? [])
        .filter((g) => g.expiryTs > now + 90 && g.markets.filter((m) => m.funded).length >= 2)
        .sort((a, b) => a.expiryTs - b.expiryTs),
    [ladders.data, now],
  );
  const liveAssets = useMemo(() => new Set(liveGroups.map((g) => g.underlying)), [liveGroups]);
  const groups = useMemo(
    () => liveGroups.filter((g) => g.underlying === asset),
    [liveGroups, asset],
  );
  // Default to the ladder whose strikes are best centred on the market price: one whose middle
  // strike the pool prices nearest 50%. An older ladder drifts off-centre when the price moves.
  const centred = (g: LadderGroup) =>
    Math.min(...g.markets.filter((m) => m.funded).map((m) => Math.abs(m.yesPrice - 0.5)));
  const group =
    groups.find((g) => g.key === groupKey) ??
    [...groups].sort((a, b) => centred(a) - centred(b) || a.expiryTs - b.expiryTs)[0];

  const setAsset = (a: Asset) => {
    userPicked.current = true;
    setAssetState(a);
    const o = ASSET_OPTIONS.find((x) => x.value === a)!;
    setDirection(o.defaultDirection);
    setUnit(ASSETS[a].defaultUnit);
    setGroupKey("");
  };
  // Until the visitor chooses, start on an asset that has a live ladder.
  useEffect(() => {
    if (userPicked.current || !ladders.data || liveAssets.has(asset)) return;
    const first = ASSET_OPTIONS.find((a) => liveAssets.has(a.value));
    if (first) {
      setAssetState(first.value);
      setDirection(first.defaultDirection);
      setUnit(ASSETS[first.value].defaultUnit);
    }
  }, [ladders.data, liveAssets, asset]);

  // Price the hedge whenever the inputs settle.
  const qty = Number(quantity);
  const size: SizeInput | null =
    sizeKind === "coverage"
      ? { kind: "coverage", fraction: Math.min(1, Math.max(0.05, coveragePct / 100)) }
      : Number(budget) > 0
        ? { kind: "budget", maxUsd: Number(budget) }
        : null;
  const inputOk = Number.isFinite(qty) && qty > 0 && size !== null && group !== undefined;

  const [pricing, setPricing] = useState<{
    status: "idle" | "loading" | "ready" | "error";
    plan?: HedgePlan;
    error?: string;
    /** True when the hedge cannot be built from this ladder (not a failure of the app). */
    unbuildable?: boolean;
  }>({ status: "idle" });
  const seq = useRef(0);
  const groupFingerprint = group ? `${group.key}:${group.loadedAt}` : "";
  useEffect(() => {
    if (!inputOk || !group || !size) {
      setPricing((p) => (p.plan ? { status: "idle" } : { status: "idle" }));
      return;
    }
    const id = ++seq.current;
    setPricing((p) => ({ status: "loading", ...(p.plan ? { plan: p.plan } : {}) }));
    const timer = setTimeout(() => {
      planHedge(getConnection(), {
        asset,
        quantity: qty,
        unit,
        direction,
        size,
        group,
        quoter: CONFIG.quoter,
      })
        .then((plan) => id === seq.current && setPricing({ status: "ready", plan }))
        .catch((e: unknown) => {
          if (id !== seq.current) return;
          setPricing({
            status: "error",
            error: e instanceof HedgeError ? e.message : errorMessage(e),
            unbuildable: e instanceof HedgeError,
          });
        });
    }, 600);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asset, qty, unit, direction, sizeKind, coveragePct, budget, groupFingerprint, inputOk]);

  const hp = pricing.plan;

  return (
    <div className="stack">
      <>
        <PageHeader eyebrow="Step 2 · Hedge" title="Build a hedge">
          Tell us what price risk you carry. We turn it into a few protection tickets whose cost is
          fixed up front: that cost is the most you can lose on the hedge, and nothing can be
          liquidated.
        </PageHeader>
        <p className="small muted">
          {fromProfile ? "Filled in from your exposure. " : "Not sure how big your exposure is? "}
          <Link to="/exposure">{fromProfile ? "Review your exposure" : "Work it out first"}</Link>
        </p>
      </>

      <div className="grid cols-2" style={{ alignItems: "start" }}>
        <Card>
          <h2>1. What are you exposed to?</h2>
          <div className="stack">
            <Field
              label="What do you buy or hold?"
              htmlFor="asset"
              hint={ASSET_OPTIONS.find((a) => a.value === asset)?.blurb ?? ""}
            >
              <select
                id="asset"
                className="input"
                value={asset}
                onChange={(e) => setAsset(e.target.value as Asset)}
              >
                {ASSET_OPTIONS.map((a) => (
                  <option key={a.value} value={a.value}>
                    {a.label}
                    {ladders.data && !liveAssets.has(a.value) ? " (no live ladder right now)" : ""}
                  </option>
                ))}
              </select>
            </Field>
            <div className="grid cols-2">
              <Field label="How much?" htmlFor="qty">
                <input
                  id="qty"
                  className="input"
                  inputMode="decimal"
                  value={quantity}
                  onChange={(e) => setQuantity(e.target.value)}
                />
              </Field>
              <Field label="Unit" htmlFor="unit">
                <select
                  id="unit"
                  className="input"
                  value={unit}
                  onChange={(e) => setUnit(e.target.value)}
                >
                  {Object.entries(spec.units).map(([k, u]) => (
                    <option key={k} value={k}>
                      {u.label}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <div className="field">
              <span id="dir-label" style={{ fontSize: "var(--font-size-sm)", fontWeight: 500 }}>
                What hurts you?
              </span>
              <Segmented
                label="What hurts you"
                value={direction}
                onChange={setDirection}
                options={[
                  { value: "cost-rises", label: "My costs go up" },
                  { value: "value-falls", label: "My value goes down" },
                ]}
              />
            </div>
            <Notice tone="info" title="Basis risk.">
              {spec.basisNote}
            </Notice>
          </div>
        </Card>

        <Card>
          <h2>2. How much protection?</h2>
          <div className="stack">
            {ladders.loading && !ladders.data ? (
              <Spinner label="Looking for live markets…" />
            ) : ladders.error ? (
              <ErrorState
                message={`Could not load markets: ${ladders.error}`}
                onRetry={ladders.reload}
              />
            ) : groups.length === 0 ? (
              <Notice tone="warning" title="No live ladder for this asset right now.">
                {plannedMessage(
                  nextPlanned(planned, now * 1000, asset) ?? nextPlanned(planned, now * 1000),
                )}{" "}
                {liveAssets.size > 0 ? (
                  <>
                    Live now:{" "}
                    {ASSET_OPTIONS.filter((a) => liveAssets.has(a.value)).map((a, i) => (
                      <span key={a.value}>
                        {i > 0 && ", "}
                        <a
                          href="#/hedge"
                          onClick={(e) => {
                            e.preventDefault();
                            setAsset(a.value);
                          }}
                        >
                          {a.value === "WTI" ? "Fuel / oil" : a.label}
                        </a>
                      </span>
                    ))}
                    .{" "}
                  </>
                ) : (
                  <>No ladder is live for any asset at the moment. </>
                )}
                You can still see past and upcoming markets in the{" "}
                <Link to="/markets">ladder markets</Link>.
              </Notice>
            ) : (
              <>
                <Field
                  label="Protect until"
                  htmlFor="expiry"
                  hint="Protection ends, and pays if it should, at this time."
                >
                  <select
                    id="expiry"
                    className="input"
                    value={group?.key ?? ""}
                    onChange={(e) => setGroupKey(e.target.value)}
                  >
                    {groups.map((g) => (
                      <option key={g.key} value={g.key}>
                        {fmtDateTime(g.expiryTs)} (in {fmtDuration(g.expiryTs - now)})
                      </option>
                    ))}
                  </select>
                </Field>
                <div className="field">
                  <span style={{ fontSize: "var(--font-size-sm)", fontWeight: 500 }}>
                    Size it by
                  </span>
                  <Segmented
                    label="Size by"
                    value={sizeKind}
                    onChange={setSizeKind}
                    options={[
                      { value: "coverage", label: "Share of my exposure" },
                      { value: "budget", label: "A budget" },
                    ]}
                  />
                </div>
                {sizeKind === "coverage" ? (
                  <Field
                    label={`Cover ${coveragePct}% of my exposure`}
                    htmlFor="cov"
                    hint="Less cover costs less and leaves you more exposed."
                  >
                    <input
                      id="cov"
                      type="range"
                      min={10}
                      max={100}
                      step={5}
                      value={coveragePct}
                      onChange={(e) => setCoveragePct(Number(e.target.value))}
                    />
                  </Field>
                ) : (
                  <Field
                    label="Most I want to spend (mock USDC)"
                    htmlFor="budget"
                    hint="The total cost, including fees, will not exceed this."
                  >
                    <input
                      id="budget"
                      className="input"
                      inputMode="decimal"
                      value={budget}
                      onChange={(e) => setBudget(e.target.value)}
                    />
                  </Field>
                )}
              </>
            )}
          </div>
        </Card>
      </div>

      {pricing.status === "error" &&
        (pricing.unbuildable ? (
          <Notice tone="warning" title="This hedge cannot be built from this ladder.">
            {pricing.error}
          </Notice>
        ) : (
          <ErrorState message={pricing.error ?? "Could not price this hedge."} />
        ))}
      {hp && (
        <PlanView
          hp={hp}
          stale={pricing.status === "loading"}
          onUseSize={(fraction) => {
            setSizeKind("coverage");
            setCoveragePct(Math.max(5, Math.floor(fraction * 100)));
          }}
        />
      )}
      {!hp && pricing.status === "loading" && (
        <Spinner label="Pricing your hedge from live markets…" />
      )}
      {hp && <BuyPanel hp={hp} />}
    </div>
  );
}

function PlanView({
  hp,
  stale,
  onUseSize,
}: {
  hp: HedgePlan;
  stale: boolean;
  onUseSize: (fraction: number) => void;
}) {
  const { plan, exposure, spot } = hp;
  const label = hp.protect === "rise" ? "rise" : "fall";
  const impactTone =
    plan.maxImpact > IMPACT_CONFIRM
      ? "danger"
      : plan.maxImpact > IMPACT_WARN
        ? "warning"
        : "success";
  return (
    <div
      className="stack"
      style={{ opacity: stale ? 0.6 : 1, transition: "opacity var(--motion-base)" }}
    >
      <Card>
        <div className="row between">
          <h2>3. Your hedge</h2>
          <Badge tone={hp.exact ? "success" : "warning"}>
            {hp.exact
              ? "Priced by simulating the real trade on chain"
              : "Estimate (could not simulate every trade)"}
          </Badge>
        </div>
        <div className="grid cols-4">
          <Stat
            label="Most you can lose (max cost)"
            value={fmtRawUsd(plan.maxCostRaw)}
            source="Includes pm-AMM's 2% fee. Fixed once you buy."
          />
          <Stat
            label="Pays out if all tickets win"
            value={fmtRawUsd(plan.maxPayoutRaw)}
            source={`${plan.tickets.length} tickets`}
          />
          <Stat
            label={`Today's ${spec(hp).exposureName} price`}
            value={fmtUsd(spot.value)}
            source={sourceLine(spot.source, spot.fetchedAt)}
          />
          <Stat
            label="Hedge pays for itself beyond"
            value={plan.breakEven !== null ? fmtUsd(plan.breakEven) : "none in range"}
            source={`Protected from ${fmtUsd(plan.attachment)} to ${fmtUsd(plan.coveredTo)}`}
          />
        </div>
        <div className="stack" style={{ marginTop: "var(--space-3)" }}>
          <div className="row">
            <Badge tone={impactTone}>
              Price impact: worst ticket {fmtPct(plan.maxImpact)} over market price
            </Badge>
            <span className="small muted">
              How much more than the pool's own price you pay because of the size of your order (the
              2% fee is separate).
            </span>
          </div>
          {hp.suggestion && plan.maxImpact > IMPACT_LIMIT && (
            <Notice
              tone={plan.maxImpact > IMPACT_CONFIRM ? "danger" : "warning"}
              title="This order is large for these pools."
            >
              {hp.suggestion.fraction > 0 ? (
                <>
                  The largest share of your exposure that costs less than {fmtPct(IMPACT_LIMIT)}{" "}
                  over the market price is <strong>about {fmtPct(hp.suggestion.fraction)}</strong>{" "}
                  (maximum cost about {fmtRawUsd(hp.suggestion.maxCostRaw)}).{" "}
                  <Button
                    small
                    variant="secondary"
                    onClick={() => onUseSize(hp.suggestion!.fraction)}
                  >
                    Use that size
                  </Button>
                </>
              ) : (
                <>
                  These pools are too shallow to price even a small order sensibly right now. Try a
                  much smaller amount, or come back when deeper ladders are live.
                </>
              )}
            </Notice>
          )}
        </div>
        <p className="small muted" style={{ marginTop: "var(--space-3)" }}>
          Your exposure: {fmtNum(exposure.userQuantity)}{" "}
          {ASSETS[exposure.asset].units[exposure.userUnit]?.label} ≈{" "}
          {fmtNum(exposure.underlyingUnits, 4)}{" "}
          {exposure.quoteUnit === "SOL" ? "SOL" : `${exposure.quoteUnit}s`}, worth about{" "}
          {fmtUsd(exposure.notionalUsd, 0)} at today's price. Protecting against a price {label}.
          Ends {fmtDateTime(hp.group.expiryTs)}.
        </p>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Pays if price ends {hp.protect === "rise" ? "at or above" : "below"}</th>
                <th className="num">Market says</th>
                <th className="num">You spend</th>
                <th className="num">Price impact</th>
                <th className="num">You get if it pays</th>
              </tr>
            </thead>
            <tbody>
              {plan.tickets.map((t) => (
                <tr key={t.marketId}>
                  <td>{fmtUsd(t.strike)}</td>
                  <td className="num">{fmtPct(t.impliedChance)} chance</td>
                  <td className="num">{fmtRawUsd(t.costRaw)}</td>
                  <td className="num">+{fmtPct(ticketPriceImpact(t))}</td>
                  <td className="num">{fmtRawUsd(t.payoffRaw)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="src-line">
          Chances come from the live pm-AMM pool prices on Solana devnet, read{" "}
          {new Date(hp.pricedAt).toLocaleTimeString()}. They already include the market's view, not
          ours.
        </p>
      </Card>

      <Card>
        <h3>What happens at different prices</h3>
        <PayoffChart rows={plan.payoffTable} spot={spot.value} />
        <div className="table-wrap" style={{ marginTop: "var(--space-3)" }}>
          <table className="table">
            <thead>
              <tr>
                <th>Price at expiry</th>
                <th className="num">
                  {hp.protect === "rise" ? "Extra cost" : "Lost value"} without hedge
                </th>
                <th className="num">Hedge pays</th>
                <th className="num">Your result with hedge</th>
              </tr>
            </thead>
            <tbody>
              {plan.payoffTable.map((r) => (
                <tr key={r.price}>
                  <td>{fmtUsd(r.price)}</td>
                  <td className="num">{fmtUsd(r.exposureLossUsd)}</td>
                  <td className="num">{fmtUsd(r.hedgePayoutUsd)}</td>
                  <td className="num">{fmtUsd(r.netUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <WhatToKnow
          items={[
            ...plan.warnings.filter((w) => !w.startsWith("Your order moves these markets")),
            ...hp.notes,
            ...exposure.assumptions,
            `The staircase can be up to ${fmtUsd(plan.maxStepErrorUsd)} away from a perfectly smooth hedge at any price.`,
          ]}
        />
      </Card>
    </div>
  );
}

/** One tidy panel instead of a stack of warnings. */
function WhatToKnow({ items }: { items: string[] }) {
  return (
    <section className="know" aria-label="What to know" style={{ marginTop: "var(--space-3)" }}>
      <p className="eyebrow">What to know</p>
      <ul>
        {items.map((t, i) => (
          <li key={i}>{t}</li>
        ))}
      </ul>
    </section>
  );
}

const spec = (hp: HedgePlan) => ASSETS[hp.exposure.asset];

function BuyPanel({ hp }: { hp: HedgePlan }) {
  const wallet = useWallet();
  const bal = useBalances();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<PurchaseResult | null>(null);
  // A purchase that stopped part-way: what was ordered and what the wallet holds now.
  const [pending, setPending] = useState<{
    intent: PurchaseIntent;
    status: ResumeStatus | null;
  } | null>(null);
  const [faucetBusy, setFaucetBusy] = useState(false);
  const [faucetMsg, setFaucetMsg] = useState<string | null>(null);
  const [faucetCapped, setFaucetCapped] = useState(false);

  const walletKey = wallet.publicKey?.toBase58() ?? null;
  useEffect(() => {
    const saved = walletKey ? loadIntent(walletKey) : null;
    if (saved) void refreshPending(saved);
  }, [walletKey]);

  const need = hp.plan.maxCostRaw;
  const lowUsdc = bal.usdcRaw !== null && bal.usdcRaw < need;
  const lowSol = bal.sol !== null && bal.sol < 0.04;
  // A badly oversized order must be acknowledged: the extra cost is real and easy to miss.
  const [ack, setAck] = useState(false);
  const needsAck = hp.plan.maxImpact > IMPACT_CONFIRM;
  // A plan that costs nothing or has no tickets means the ladder sits too far from the price.
  const buyable = hp.plan.maxCostRaw > 0n && hp.plan.tickets.length > 0;

  function complete(res: PurchaseResult) {
    if (!wallet.publicKey) return;
    setResult(res);
    saveReceipt({
      id: res.signatures[0] ?? crypto.randomUUID(),
      wallet: wallet.publicKey.toBase58(),
      boughtAt: new Date().toISOString(),
      asset: hp.exposure.asset,
      direction: hp.exposure.direction,
      quantity: hp.exposure.userQuantity,
      unit: hp.exposure.userUnit,
      underlyingUnits: hp.exposure.underlyingUnits,
      spot: hp.spot.value,
      spotSource: `${hp.spot.source}, read ${hp.spot.fetchedAt}`,
      expiryTs: res.expiryTs,
      premiumPaidRaw: res.premiumPaidRaw.toString(),
      quotedMaxRaw: res.quotedMaxRaw.toString(),
      signatures: res.signatures,
      tickets: res.tickets.map((t) => ({
        marketId: t.marketId,
        strike: t.strike,
        side: t.side,
        tokensRaw: t.tokensRaw.toString(),
        costRaw: t.costRaw.toString(),
      })),
    });
  }

  async function refreshPending(intent: PurchaseIntent) {
    setPending({ intent, status: null });
    try {
      setPending({ intent, status: await inspectPurchase(getConnection(), intent) });
    } catch {
      setPending({ intent, status: null });
    }
  }

  async function finish() {
    if (!wallet.publicKey || !pending) return;
    setBusy(true);
    setError(null);
    try {
      const res = await finishPurchase(
        getConnection(),
        {
          publicKey: wallet.publicKey,
          signAllTransactions: wallet.signAllTransactions as never,
          signTransaction: wallet.signTransaction as never,
        },
        pending.intent,
        setStatus,
      );
      setPending(null);
      complete(res);
      notifyBalancesChanged();
    } catch (e) {
      const msg = errorMessage(e);
      if (e instanceof PartialPurchaseError) await refreshPending(e.intent);
      setError(
        /reject|denied|cancel/i.test(msg)
          ? "You declined the request in your wallet. Nothing more was bought."
          : `Could not finish the purchase: ${msg}`,
      );
    } finally {
      setBusy(false);
      setStatus("");
    }
  }

  async function buy() {
    if (!wallet.publicKey) return;
    setBusy(true);
    setError(null);
    setStatus("Preparing…");
    try {
      const res = await purchaseHedge(
        getConnection(),
        {
          publicKey: wallet.publicKey,
          signAllTransactions: wallet.signAllTransactions as never,
          signTransaction: wallet.signTransaction as never,
        },
        hp,
        setStatus,
      );
      complete(res);
      notifyBalancesChanged();
    } catch (e) {
      const msg = errorMessage(e);
      if (e instanceof PartialPurchaseError) {
        await refreshPending(e.intent);
        setError(`The purchase stopped part-way: ${msg}`);
        return;
      }
      setError(
        /reject|denied|cancel/i.test(msg)
          ? "You declined the request in your wallet. Nothing was bought."
          : /0x1771|Slippage|slippage/i.test(msg)
            ? "The price moved while you were signing. Nothing was bought. Press Buy again to re-price."
            : /insufficient|0x1\b/i.test(msg)
              ? "Not enough SOL or mock USDC for this purchase. Nothing was bought."
              : `The purchase did not go through: ${msg}`,
      );
    } finally {
      setBusy(false);
      setStatus("");
    }
  }

  if (result) {
    return (
      <Card className="fade-in">
        <h2>Protection bought</h2>
        <Notice tone="success">
          You paid <strong>{fmtRawUsd(result.premiumPaidRaw)}</strong> (the most you can lose on
          this hedge was {fmtRawUsd(result.quotedMaxRaw)}). Your tickets stay in your wallet until
          the market ends at {fmtDateTime(result.expiryTs)}.
        </Notice>
        <ul>
          {result.signatures.map((s) => (
            <li key={s}>
              <a href={explorerTx(s)} target="_blank" rel="noreferrer" className="mono">
                {s.slice(0, 20)}…
              </a>{" "}
              on Solana Explorer (devnet)
            </li>
          ))}
        </ul>
        <p className="small muted">
          After expiry anyone can propose the outcome, and you can follow it in the{" "}
          <Link to="/court">settlement court</Link>. Winning tickets pay 1 mock USDC each when you
          claim.
        </p>
      </Card>
    );
  }

  if (pending) {
    const st = pending.status;
    return (
      <Card className="fade-in">
        <h2>Your purchase stopped part-way</h2>
        <Notice tone="warning">
          Some of your tickets were bought and some were not. Nothing will be bought twice:
          finishing sends only the missing tickets.
        </Notice>
        {!st ? (
          <Spinner label="Checking what your wallet holds…" />
        ) : (
          <div className="stack">
            <div className="grid cols-3">
              <Stat label="Paid so far (exact)" value={fmtRawUsd(st.paidRaw)} />
              <Stat label="Bought" value={`${st.held.length} of ${st.tickets.length} tickets`} />
              <Stat label="Most the rest can cost" value={fmtRawUsd(st.remainingMaxRaw)} />
            </div>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Strike</th>
                    <th>Status</th>
                    <th className="num">Tokens received</th>
                    <th className="num">Cost</th>
                  </tr>
                </thead>
                <tbody>
                  {st.tickets.map((t) => (
                    <tr key={t.ticket.marketId}>
                      <td>{fmtUsd(t.ticket.strike)}</td>
                      <td>
                        <Badge tone={t.held ? "success" : "warning"}>
                          {t.held ? "bought" : "missing"}
                        </Badge>
                      </td>
                      <td className="num">{fmtRawUsd(t.receivedRaw > 0n ? t.receivedRaw : 0n)}</td>
                      <td className="num">{fmtRawUsd(BigInt(t.ticket.costRaw))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {st.complete ? (
              <Notice tone="success">Every ticket is already in your wallet.</Notice>
            ) : null}
          </div>
        )}
        {error && <Notice tone="danger">{error}</Notice>}
        <div className="row">
          <Button onClick={() => void finish()} busy={busy} disabled={!st}>
            {busy ? status || "Working…" : st?.complete ? "Save my receipt" : "Finish my purchase"}
          </Button>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => {
              clearIntent(pending.intent.wallet);
              setPending(null);
              setError(null);
            }}
          >
            Discard this record
          </Button>
        </div>
        <p className="small muted">
          Discarding only forgets this record in your browser. Tickets already in your wallet stay
          yours.
        </p>
      </Card>
    );
  }

  return (
    <Card>
      <h2>4. Buy</h2>
      {!wallet.connected ? (
        <Notice tone="info">
          Connect a wallet (top right) to buy. You can use the Devnet Test Wallet if you do not have
          one.
        </Notice>
      ) : (
        <div className="stack">
          <div className="grid cols-3">
            <Stat
              label="Your mock USDC"
              value={bal.usdc !== null ? fmtNum(Number(bal.usdc)) : "…"}
            />
            <Stat
              label="Your devnet SOL"
              value={bal.sol !== null ? bal.sol.toFixed(3) : "…"}
              source="Pays network fees and token-account rent"
            />
            <Stat label="Maximum cost" value={fmtRawUsd(need)} />
          </div>
          {lowUsdc && (
            <Notice tone="warning" title="You need more mock USDC.">
              <Button
                small
                busy={faucetBusy}
                onClick={async () => {
                  setFaucetBusy(true);
                  const r = await requestMockUsdc(wallet.publicKey!.toBase58());
                  setFaucetMsg(r.message);
                  setFaucetCapped(r.rateLimited === true);
                  setFaucetBusy(false);
                }}
              >
                Get 1,000 mock USDC
              </Button>{" "}
              {faucetMsg}
              {faucetCapped && wallet.publicKey && (
                <UsdcFallback address={wallet.publicKey.toBase58()} />
              )}
            </Notice>
          )}
          {lowSol && wallet.publicKey && (
            <Notice tone="warning" title="You need a little devnet SOL for fees.">
              <SolHelper address={wallet.publicKey.toBase58()} />
            </Notice>
          )}
          {!buyable && (
            <Notice tone="warning" title="This hedge cannot be bought as priced.">
              The plan costs nothing or has no tickets, which means this ladder sits too far from
              today's price to protect you. Choose another expiry, or come back when a ladder
              centred on the current price is live.
            </Notice>
          )}
          <Notice tone="info">
            Make sure your wallet is set to <strong>Devnet</strong>. You will be asked to approve{" "}
            {hp.plan.tickets.length > 2 ? "a few transactions" : "one or two transactions"} at once.
          </Notice>
          {needsAck && (
            <label className="row small" style={{ alignItems: "flex-start" }}>
              <input
                type="checkbox"
                checked={ack}
                onChange={(e) => setAck(e.target.checked)}
                style={{ marginTop: 4 }}
              />
              <span>
                I understand this order is large for the pools: the worst ticket costs{" "}
                {fmtPct(hp.plan.maxImpact)} more than the market's own price, on top of the 2% fee.
              </span>
            </label>
          )}
          {error && <Notice tone="danger">{error}</Notice>}
          <div className="row">
            <Button
              busy={busy}
              disabled={lowUsdc || lowSol || !buyable || (needsAck && !ack)}
              onClick={buy}
            >
              Buy protection for up to {fmtRawUsd(need)}
            </Button>
            {busy && <span className="muted small">{status}</span>}
          </div>
          <p className="small muted">
            Each ticket is a share in a PREDICT pm-AMM market on Solana. The price you see already
            includes pm-AMM's 2% fee. If the price moves more than 3% before your trade lands, it is
            cancelled and costs you only the network fee.
          </p>
        </div>
      )}
    </Card>
  );
}
