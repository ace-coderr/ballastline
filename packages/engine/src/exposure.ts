/**
 * Exposure model: turn "I burn 5,000 litres of diesel a month" into the number
 * of underlying units a hedge must cover, with every assumption stated.
 */

/** Exact unit definitions (international standards). */
export const GRAMS_PER_TROY_OUNCE = 31.1034768;
export const LITRES_PER_BARREL = 158.987294928; // US oil barrel, 42 US gallons
export const POUNDS_PER_TONNE = 2204.62262185;

export type Asset = "GOLD" | "WTI" | "COPPER" | "SOL";
/** Direction of the user's pain. */
export type Direction = "cost-rises" | "value-falls";

export interface UnitDef {
  label: string;
  /** Multiply a quantity in this unit by `toQuote` to get the market's quote unit. */
  toQuote: number;
}

export interface AssetSpec {
  asset: Asset;
  /** Phoenix market symbol. */
  phoenixSymbol: string;
  /** Unit the market price is quoted in. */
  quoteUnit: string;
  /** What the user is exposed to, in plain words. */
  exposureName: string;
  units: Record<string, UnitDef>;
  defaultUnit: string;
  /** Default hedge ratio (underlying units per user unit, after unit conversion). */
  defaultHedgeRatio: number;
  /** Plain-language basis-risk note shown next to every quote. */
  basisNote: string;
}

export const ASSETS: Record<Asset, AssetSpec> = {
  GOLD: {
    asset: "GOLD",
    phoenixSymbol: "GOLD",
    quoteUnit: "troy ounce",
    exposureName: "gold",
    units: {
      g: { label: "grams", toQuote: 1 / GRAMS_PER_TROY_OUNCE },
      kg: { label: "kilograms", toQuote: 1000 / GRAMS_PER_TROY_OUNCE },
      oz: { label: "troy ounces", toQuote: 1 },
    },
    defaultUnit: "g",
    defaultHedgeRatio: 1,
    basisNote:
      "Settles on the spot gold price (XAU/USD). Your jewellery or bullion price may differ slightly from spot (fabrication premium, local market).",
  },
  WTI: {
    asset: "WTI",
    phoenixSymbol: "WTIOIL",
    quoteUnit: "barrel",
    exposureName: "diesel (hedged with WTI crude)",
    units: {
      L: { label: "litres of diesel", toQuote: 1 / LITRES_PER_BARREL },
      bbl: { label: "barrels", toQuote: 1 },
    },
    defaultUnit: "L",
    defaultHedgeRatio: 1,
    basisNote:
      "Diesel is not crude oil. This hedge pays out on WTI crude. The assumption is that one barrel of diesel moves by about the same dollars as one barrel of crude (hedge ratio 1.0). That ratio is an assumption, not a measured figure. Refining margins and your local pump price can move differently, so some risk stays with you.",
  },
  COPPER: {
    asset: "COPPER",
    phoenixSymbol: "COPPER",
    quoteUnit: "pound",
    exposureName: "copper",
    units: {
      lb: { label: "pounds", toQuote: 1 },
      kg: { label: "kilograms", toQuote: 2.20462262185 },
      t: { label: "tonnes", toQuote: POUNDS_PER_TONNE },
    },
    defaultUnit: "t",
    defaultHedgeRatio: 1,
    basisNote:
      "Settles on the COMEX-style copper price (HG, quoted per pound). Your supplier's price can differ by a local premium or fabrication cost.",
  },
  SOL: {
    asset: "SOL",
    phoenixSymbol: "SOL",
    quoteUnit: "SOL",
    exposureName: "SOL",
    units: { SOL: { label: "SOL", toQuote: 1 } },
    defaultUnit: "SOL",
    defaultHedgeRatio: 1,
    basisNote: "Settles on the SOL/USD price from Phoenix and Pyth. Little basis risk.",
  },
};

export interface ExposureInput {
  asset: Asset;
  /** Positive amount in `unit`. */
  quantity: number;
  unit: string;
  direction: Direction;
  /** How many days ahead the protection should last. */
  horizonDays: number;
  /** Override the default hedge ratio (documented in the UI). */
  hedgeRatio?: number;
}

export interface Exposure {
  asset: Asset;
  direction: Direction;
  horizonDays: number;
  userQuantity: number;
  userUnit: string;
  /** Underlying units in the market's quote unit that the hedge must cover. */
  underlyingUnits: number;
  quoteUnit: string;
  hedgeRatio: number;
  /** Notional at the given spot, in USD. */
  notionalUsd: number;
  spotUsd: number;
  basisNote: string;
  assumptions: string[];
}

export class ExposureError extends Error {}

export function profileExposure(input: ExposureInput, spotUsd: number): Exposure {
  const spec = ASSETS[input.asset];
  const unit = spec.units[input.unit];
  if (!unit) {
    throw new ExposureError(
      `Unit "${input.unit}" is not supported for ${spec.exposureName}. Use: ${Object.keys(spec.units).join(", ")}.`,
    );
  }
  if (!Number.isFinite(input.quantity) || input.quantity <= 0) {
    throw new ExposureError("Quantity must be a positive number.");
  }
  if (!Number.isFinite(spotUsd) || spotUsd <= 0) {
    throw new ExposureError("A live price is required to size the hedge.");
  }
  if (!Number.isFinite(input.horizonDays) || input.horizonDays <= 0) {
    throw new ExposureError("Horizon must be a positive number of days.");
  }
  const hedgeRatio = input.hedgeRatio ?? spec.defaultHedgeRatio;
  if (!Number.isFinite(hedgeRatio) || hedgeRatio <= 0 || hedgeRatio > 5) {
    throw new ExposureError("Hedge ratio must be between 0 and 5.");
  }
  const underlyingUnits = input.quantity * unit.toQuote * hedgeRatio;
  // A 1:1 conversion (SOL held in SOL) is not worth a line.
  const assumptions: string[] =
    unit.toQuote === 1
      ? []
      : [
          `1 ${unit.label.replace(/^litres of /, "litre of ")} converts to ${unit.toQuote.toPrecision(8)} ${spec.quoteUnit === "SOL" ? "SOL" : `${spec.quoteUnit}s`} of the market's price unit.`,
        ];
  if (input.asset === "WTI") {
    assumptions.push(
      `Hedge ratio ${hedgeRatio}: ${hedgeRatio} barrel(s) of crude exposure per barrel of diesel burned. This is an assumption.`,
    );
  }
  return {
    asset: input.asset,
    direction: input.direction,
    horizonDays: input.horizonDays,
    userQuantity: input.quantity,
    userUnit: input.unit,
    underlyingUnits,
    quoteUnit: spec.quoteUnit,
    hedgeRatio,
    notionalUsd: underlyingUnits * spotUsd,
    spotUsd,
    basisNote: spec.basisNote,
    assumptions,
  };
}
