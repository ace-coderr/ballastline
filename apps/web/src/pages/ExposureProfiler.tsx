import { useMemo, useState } from "react";
import { phoenix } from "../lib/phoenix";
import { Link } from "react-router-dom";
import { ASSETS, profileExposure, type Asset, type Direction } from "@ballastline/engine";
import {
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
import { fmtNum, fmtPct, fmtUsd } from "../lib/format";
import { useAsync } from "../lib/hooks";

const ASSET_LIST: { value: Asset; label: string; blurb: string; direction: Direction }[] = [
  {
    value: "WTI",
    label: "Fuel (diesel, hedged with WTI crude)",
    blurb: "For fleets, generators and anyone who burns diesel.",
    direction: "cost-rises",
  },
  {
    value: "GOLD",
    label: "Gold",
    blurb: "For jewellers and anyone holding bullion.",
    direction: "value-falls",
  },
  {
    value: "COPPER",
    label: "Copper",
    blurb: "For contractors and manufacturers buying copper.",
    direction: "cost-rises",
  },
  {
    value: "SOL",
    label: "SOL",
    blurb: "For income or a treasury held in SOL.",
    direction: "value-falls",
  },
];
const HORIZONS = [7, 14, 30, 60, 90];

export function ExposureProfiler() {
  const [asset, setAsset] = useState<Asset>("WTI");
  const spec = ASSETS[asset];
  const [unit, setUnit] = useState(spec.defaultUnit);
  const [quantity, setQuantity] = useState("5000");
  const [direction, setDirection] = useState<Direction>("cost-rises");
  const [days, setDays] = useState(30);
  const [ratio, setRatio] = useState("1");

  const pick = (a: Asset) => {
    setAsset(a);
    setUnit(ASSETS[a].defaultUnit);
    setDirection(ASSET_LIST.find((x) => x.value === a)!.direction);
    setRatio("1");
  };

  // Live price and real daily history, read from Phoenix.
  const data = useAsync(async () => {
    const ph = phoenix();
    const sym = ASSETS[asset].phoenixSymbol;
    const [mark, candles] = await Promise.all([ph.markPrice(sym), ph.candles(sym, "1d", 365)]);
    return { mark, candles };
  }, [asset]);

  const view = useMemo(() => {
    const d = data.data;
    const qty = Number(quantity);
    if (!d || !(qty > 0)) return null;
    try {
      const exposure = profileExposure(
        {
          asset,
          quantity: qty,
          unit,
          direction,
          horizonDays: days,
          ...(asset === "WTI" ? { hedgeRatio: Number(ratio) } : {}),
        },
        d.mark.value,
      );
      // Typical move over the horizon: daily log-return volatility scaled by sqrt(days).
      const closes = d.candles.value.map((c) => c.markClose);
      const rets = closes.slice(1).map((c, i) => Math.log(c / closes[i]!));
      const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
      const sd = Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (rets.length - 1));
      const typical = sd * Math.sqrt(days);
      return { exposure, typical, dailySd: sd, rets: rets.length };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) } as const;
    }
  }, [data.data, asset, unit, quantity, direction, days, ratio]);

  return (
    <div className="stack">
      <>
        <PageHeader eyebrow="Step 1 · Exposure" title="Your exposure">
          Start here. Tell us what you buy or hold, in the units you actually use, and we translate
          it into what is at stake at today's live price and what a normal swing could cost you.
        </PageHeader>
      </>

      <div className="grid cols-2" style={{ alignItems: "start" }}>
        <Card>
          <h2>What do you carry?</h2>
          <div className="stack">
            <Field
              label="What do you buy or hold?"
              htmlFor="ep-asset"
              hint={ASSET_LIST.find((a) => a.value === asset)?.blurb ?? ""}
            >
              <select
                id="ep-asset"
                className="input"
                value={asset}
                onChange={(e) => pick(e.target.value as Asset)}
              >
                {ASSET_LIST.map((a) => (
                  <option key={a.value} value={a.value}>
                    {a.label}
                  </option>
                ))}
              </select>
            </Field>
            <div className="grid cols-2">
              <Field label="How much?" htmlFor="ep-qty">
                <input
                  id="ep-qty"
                  className="input"
                  inputMode="decimal"
                  value={quantity}
                  onChange={(e) => setQuantity(e.target.value)}
                />
              </Field>
              <Field label="Unit" htmlFor="ep-unit">
                <select
                  id="ep-unit"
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
            <Field
              label="Over how many days?"
              htmlFor="ep-days"
              hint="For example, one month of fuel use."
            >
              <select
                id="ep-days"
                className="input"
                value={days}
                onChange={(e) => setDays(Number(e.target.value))}
              >
                {HORIZONS.map((d) => (
                  <option key={d} value={d}>
                    {d} days
                  </option>
                ))}
              </select>
            </Field>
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
            {asset === "WTI" && (
              <Field
                label="Dollars of crude per dollar of diesel (hedge ratio)"
                htmlFor="ep-ratio"
                hint="Our default is 1.0, an assumption and not a measured figure. Lower it if you think your diesel moves less than crude."
              >
                <input
                  id="ep-ratio"
                  className="input"
                  inputMode="decimal"
                  value={ratio}
                  onChange={(e) => setRatio(e.target.value)}
                />
              </Field>
            )}
          </div>
        </Card>

        <Card>
          <h2>What is at stake</h2>
          {data.loading && !data.data && (
            <Spinner label="Reading the live price and price history…" />
          )}
          {data.error && (
            <ErrorState message={`Could not read Phoenix: ${data.error}`} onRetry={data.reload} />
          )}
          {data.data && view && "error" in view && <Notice tone="warning">{view.error}</Notice>}
          {data.data && view && !("error" in view) && (
            <div className="stack">
              <Stat
                label={`Today's ${asset === "WTI" ? "WTI crude oil" : spec.exposureName} price per ${spec.quoteUnit}`}
                value={fmtUsd(data.data.mark.value)}
                source={sourceLine(data.data.mark.source, data.data.mark.fetchedAt)}
              />
              <Stat
                label="Your exposure in the market's units"
                value={`${fmtNum(view.exposure.underlyingUnits, 4)} ${view.exposure.quoteUnit === "SOL" ? "SOL" : `${view.exposure.quoteUnit}s`}`}
                source={view.exposure.assumptions.join(" ")}
              />
              <Stat
                label="Worth about"
                value={fmtUsd(view.exposure.notionalUsd, 0)}
                source="at today's price"
              />
              <Stat
                label={`A normal swing over ${days} days`}
                value={`±${fmtPct(view.typical, 1)} ≈ ±${fmtUsd(view.exposure.notionalUsd * view.typical, 0)}`}
                source={`One standard deviation, from ${view.rets} days of real Phoenix daily prices (${data.data.candles.source}). Bigger swings happen.`}
              />
            </div>
          )}
        </Card>
      </div>

      {data.data && view && !("error" in view) && (
        <>
          <Card>
            <h2>What different price moves would do to you</h2>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>If the price moves</th>
                    <th className="num">Price</th>
                    <th className="num">
                      {direction === "cost-rises" ? "Your extra cost" : "Your lost value"}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {[-0.2, -0.1, -0.05, 0.05, 0.1, 0.2].map((m) => {
                    const hurts = direction === "cost-rises" ? m > 0 : m < 0;
                    return (
                      <tr key={m}>
                        <td>
                          {m > 0 ? "up" : "down"} {fmtPct(Math.abs(m))}
                        </td>
                        <td className="num">{fmtUsd(data.data!.mark.value * (1 + m))}</td>
                        <td className="num">
                          {hurts
                            ? fmtUsd(view.exposure.notionalUsd * Math.abs(m), 0)
                            : `${fmtUsd(view.exposure.notionalUsd * Math.abs(m), 0)} better off`}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>

          <Notice tone="info" title="Basis risk.">
            {view.exposure.basisNote}
          </Notice>

          <Card>
            <h2>What next</h2>
            <p className="muted">
              Turn this into a hedge whose cost is fixed up front, or compare it with doing the same
              thing as a leveraged perpetual.
            </p>
            <div className="row">
              <Link
                className="btn"
                to={`/hedge?asset=${asset}&qty=${encodeURIComponent(quantity)}&unit=${unit}&dir=${direction}`}
              >
                Build a hedge for this
              </Link>
              <Link className="btn secondary" to="/perp">
                Compare with a perp
              </Link>
            </div>
          </Card>
        </>
      )}
    </div>
  );
}
