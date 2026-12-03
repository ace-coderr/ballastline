import { useMemo, useState } from "react";
import { phoenix } from "../lib/phoenix";
import { Link } from "react-router-dom";
import {
  ASSETS,
  backtestLiquidations,
  fundingEstimate,
  perpPosition,
  profileExposure,
  type Asset,
  type Direction,
} from "@ballastline/engine";
import {
  Badge,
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
import { useAsync } from "../lib/hooks";
import { fmtNum, fmtPct, fmtUsd } from "../lib/format";

const ASSET_LIST: { value: Asset; label: string; defaultDirection: Direction }[] = [
  { value: "GOLD", label: "Gold", defaultDirection: "value-falls" },
  { value: "WTI", label: "Fuel (diesel, hedged with WTI crude)", defaultDirection: "cost-rises" },
  { value: "COPPER", label: "Copper", defaultDirection: "cost-rises" },
  { value: "SOL", label: "SOL", defaultDirection: "value-falls" },
];

const HORIZONS = [1, 3, 7, 14, 30];

export function PerpLens() {
  const [asset, setAsset] = useState<Asset>("GOLD");
  const spec = ASSETS[asset];
  const [unit, setUnit] = useState(spec.defaultUnit);
  const [quantity, setQuantity] = useState("100");
  const [direction, setDirection] = useState<Direction>("value-falls");
  const [leverage, setLeverage] = useState(10);
  const [days, setDays] = useState(7);

  // Real Phoenix data, read once per asset and horizon bucket.
  const candleTf = days <= 14 ? "4h" : "1d";
  const data = useAsync(async () => {
    const ph = phoenix();
    const symbol = ASSETS[asset].phoenixSymbol;
    const [market, mark, candles, funding] = await Promise.all([
      ph.market(symbol),
      ph.markPrice(symbol),
      ph.candles(symbol, candleTf, 2500),
      ph.fundingHistory(symbol),
    ]);
    return { market, mark, candles, funding };
  }, [asset, candleTf]);

  const view = useMemo(() => {
    const d = data.data;
    const qty = Number(quantity);
    if (!d || !(qty > 0)) return null;
    try {
      const exposure = profileExposure(
        { asset, quantity: qty, unit, direction, horizonDays: days },
        d.mark.value,
      );
      const side = direction === "cost-rises" ? ("long" as const) : ("short" as const);
      const m = d.market.value;
      const lev = Math.min(leverage, m.maxLeverage);
      const pos = perpPosition({
        side,
        units: exposure.underlyingUnits,
        entryPrice: d.mark.value,
        leverage: lev,
        maxLeverage: m.maxLeverage,
        maintenanceFactor: m.maintenancePercent / 100,
        takerFee: m.takerFee,
      });
      const funding = fundingEstimate(d.funding.value, side, pos.notionalUsd, days);
      const candleHours = candleTf === "4h" ? 4 : 24;
      let back = null as ReturnType<typeof backtestLiquidations> | null;
      let backError: string | null = null;
      try {
        back = backtestLiquidations(
          d.candles.value,
          candleHours,
          days,
          side,
          pos.liquidationDistance,
          m.maxLeverage,
          m.maintenancePercent / 100,
        );
      } catch (e) {
        backError = e instanceof Error ? e.message : String(e);
      }
      return { exposure, side, m, lev, pos, funding, back, backError };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) } as const;
    }
  }, [data.data, asset, unit, quantity, direction, leverage, days, candleTf]);

  const setAssetAndDefaults = (a: Asset) => {
    setAsset(a);
    setUnit(ASSETS[a].defaultUnit);
    setDirection(ASSET_LIST.find((x) => x.value === a)!.defaultDirection);
  };

  const maxLev = data.data?.market.value.maxLeverage ?? 25;

  return (
    <div className="stack">
      <>
        <PageHeader eyebrow="Compare" title="Perp lens">
          The same protection built the other way: as a leveraged perpetual on Phoenix. Everything
          below is computed from Phoenix's live price, funding rates and price history, so you can
          see what a perp would actually have done to you.
        </PageHeader>
      </>

      <Card>
        <div className="grid cols-2" style={{ alignItems: "start" }}>
          <div className="stack">
            <Field label="What do you buy or hold?" htmlFor="pl-asset">
              <select
                id="pl-asset"
                className="input"
                value={asset}
                onChange={(e) => setAssetAndDefaults(e.target.value as Asset)}
              >
                {ASSET_LIST.map((a) => (
                  <option key={a.value} value={a.value}>
                    {a.label}
                  </option>
                ))}
              </select>
            </Field>
            <div className="grid cols-2">
              <Field label="How much?" htmlFor="pl-qty">
                <input
                  id="pl-qty"
                  className="input"
                  inputMode="decimal"
                  value={quantity}
                  onChange={(e) => setQuantity(e.target.value)}
                />
              </Field>
              <Field label="Unit" htmlFor="pl-unit">
                <select
                  id="pl-unit"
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
              <span style={{ fontSize: "var(--font-size-sm)", fontWeight: 500 }}>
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
          </div>
          <div className="stack">
            <Field
              label={`Leverage: ${leverage}x`}
              htmlFor="pl-lev"
              hint={`Phoenix allows up to ${maxLev}x on this market. Less leverage means a bigger cushion.`}
            >
              <input
                id="pl-lev"
                type="range"
                min={1}
                max={maxLev}
                step={1}
                value={Math.min(leverage, maxLev)}
                onChange={(e) => setLeverage(Number(e.target.value))}
              />
            </Field>
            <Field label="How long do you need protection?" htmlFor="pl-days">
              <select
                id="pl-days"
                className="input"
                value={days}
                onChange={(e) => setDays(Number(e.target.value))}
              >
                {HORIZONS.map((d) => (
                  <option key={d} value={d}>
                    {d} day{d === 1 ? "" : "s"}
                  </option>
                ))}
              </select>
            </Field>
            <Notice tone="info">
              To hedge{" "}
              {direction === "cost-rises"
                ? "a rising cost you would go LONG"
                : "a falling value you would go SHORT"}{" "}
              the perp, sized to your exposure.
            </Notice>
          </div>
        </div>
      </Card>

      {data.loading && !data.data && (
        <Spinner label="Reading Phoenix prices, funding and history…" />
      )}
      {data.error && (
        <ErrorState message={`Could not read Phoenix: ${data.error}`} onRetry={data.reload} />
      )}

      {data.data && view && "error" in view && <ErrorState message={view.error} />}
      {data.data && view && !("error" in view) && (
        <>
          <Card>
            <div className="row between">
              <h2>If you used a perp</h2>
              <Badge tone="info">
                {view.side.toUpperCase()} {fmtNum(view.exposure.underlyingUnits, 4)}{" "}
                {view.exposure.quoteUnit === "SOL" ? "SOL" : `${view.exposure.quoteUnit}s`} at{" "}
                {view.lev}x
              </Badge>
            </div>
            <div className="grid cols-4">
              <Stat
                label="Price now (Phoenix mark)"
                value={fmtUsd(data.data.mark.value)}
                source={sourceLine(data.data.mark.source, data.data.mark.fetchedAt)}
              />
              <Stat
                label="You would put up"
                value={fmtUsd(view.pos.collateralUsd)}
                source={`for a ${fmtUsd(view.pos.notionalUsd, 0)} position`}
              />
              <Stat
                label="Liquidated if price goes to"
                value={fmtUsd(view.pos.liquidationPrice)}
                source={`only ${fmtPct(view.pos.liquidationDistance, 1)} away; lose the ${fmtUsd(view.pos.collateralUsd)}`}
              />
              <Stat
                label={`Funding over ${days} day${days === 1 ? "" : "s"}`}
                value={`${view.funding.expectedCostUsd >= 0 ? "" : "+"}${fmtUsd(Math.abs(view.funding.expectedCostUsd))}`}
                source={`${view.funding.expectedCostUsd >= 0 ? "you pay" : "you receive"} at the recent average. If the worst hourly rate seen held all period you would ${view.funding.stressCostUsd >= 0 ? "pay" : "receive"} ${fmtUsd(Math.abs(view.funding.stressCostUsd))}`}
              />
            </div>
            <p className="src-line">
              Phoenix publishes max leverage {view.m.maxLeverage}x, maintenance at{" "}
              {view.m.maintenancePercent}% of initial margin, taker fee {fmtPct(view.m.takerFee, 3)}{" "}
              ({fmtUsd(view.pos.entryFeeUsd)} to open).{" "}
              {view.m.isolatedOnly ? "This market is isolated-margin only. " : ""}
              Funding from {data.data.funding.value.length} hourly rates ({data.data.funding.source}
              ). Liquidation price is an estimate from Phoenix's published margin rule for a single
              position, not your account's live health.
            </p>
          </Card>

          <Card>
            <h2>How often would this have been liquidated?</h2>
            {view.back ? (
              <>
                <div className="grid cols-3">
                  <Stat
                    label={`${days}-day windows liquidated`}
                    value={fmtPct(view.back.liquidatedFraction, 1)}
                    source={`${view.back.liquidated} of ${view.back.windows} windows`}
                  />
                  <Stat
                    label="Worst move against you"
                    value={fmtPct(view.back.worstAdverseMove, 1)}
                    source={`in any ${days}-day window`}
                  />
                  <Stat
                    label="Would have liquidated above"
                    value={`${Number.isFinite(view.back.worstMoveLiquidatesAbove) ? view.back.worstMoveLiquidatesAbove.toFixed(1) : "any"}x`}
                    source="leverage, for the worst window"
                  />
                </div>
                <Notice
                  tone={
                    view.back.liquidatedFraction > 0.1
                      ? "danger"
                      : view.back.liquidatedFraction > 0
                        ? "warning"
                        : "success"
                  }
                >
                  {view.back.liquidatedFraction === 0
                    ? `At ${view.lev}x this position would not have been liquidated in any ${days}-day window in the history below. Higher leverage or longer horizons change that.`
                    : `At ${view.lev}x, a position opened on a random day would have been liquidated in about ${fmtPct(view.back.liquidatedFraction, 1)} of ${days}-day windows, even if the price later recovered.`}
                </Notice>
                <p className="src-line">
                  Real Phoenix {candleTf} candles ({data.data.candles.source}):{" "}
                  {view.back.candleCount} candles from {view.back.firstCandle.slice(0, 10)} to{" "}
                  {view.back.lastCandle.slice(0, 10)}. Each window starts at a candle's open and
                  checks every later low (for longs) or high (for shorts) against the liquidation
                  level. History before a market's listing reflects Phoenix's index, and past moves
                  do not predict future ones.
                </p>
              </>
            ) : (
              <Notice tone="warning">Not enough history for this horizon: {view.backError}</Notice>
            )}
          </Card>

          <Card>
            <h2>Why not just a perp?</h2>
            <ul>
              <li>
                A perp can be <strong>liquidated</strong>: here at{" "}
                {fmtUsd(view.pos.liquidationPrice)}, {fmtPct(view.pos.liquidationDistance, 1)} from
                today. A Ballastline ticket cannot; its cost is the most you can lose.
              </li>
              <li>
                A perp <strong>charges funding</strong> while you hold it (
                {view.funding.expectedCostUsd >= 0
                  ? "about " +
                    fmtUsd(view.funding.expectedCostUsd) +
                    " over this horizon at recent rates"
                  : "it has recently paid shorts, but that can flip"}
                ). A ticket's price is paid once.
              </li>
              <li>
                A perp is <strong>smooth</strong> and settles continuously. A ladder pays in steps
                and only at its end time, and a thin pool can cost more than its quoted price. That
                is the honest trade-off.
              </li>
            </ul>
            <Link
              className="btn"
              to={`/hedge?asset=${asset}&qty=${encodeURIComponent(quantity)}&unit=${unit}&dir=${direction}`}
            >
              See the same exposure as capped-loss tickets
            </Link>
          </Card>
        </>
      )}
    </div>
  );
}
