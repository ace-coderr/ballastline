import { describe, expect, it } from "vitest";
import {
  ExposureError,
  GRAMS_PER_TROY_OUNCE,
  LITRES_PER_BARREL,
  POUNDS_PER_TONNE,
  profileExposure,
} from "./exposure";

describe("profileExposure", () => {
  it("converts grams of gold to troy ounces", () => {
    const e = profileExposure(
      { asset: "GOLD", quantity: 500, unit: "g", direction: "value-falls", horizonDays: 30 },
      3600,
    );
    expect(e.underlyingUnits).toBeCloseTo(500 / GRAMS_PER_TROY_OUNCE, 10);
    expect(e.underlyingUnits).toBeCloseTo(16.0753, 3);
    expect(e.notionalUsd).toBeCloseTo(e.underlyingUnits * 3600, 6);
    expect(e.quoteUnit).toBe("troy ounce");
  });

  it("converts litres of diesel to barrels with the stated hedge ratio", () => {
    const e = profileExposure(
      { asset: "WTI", quantity: 5000, unit: "L", direction: "cost-rises", horizonDays: 30 },
      87,
    );
    expect(e.underlyingUnits).toBeCloseTo(5000 / LITRES_PER_BARREL, 10);
    expect(e.underlyingUnits).toBeCloseTo(31.4486, 3);
    expect(e.assumptions.join(" ")).toMatch(/assumption/i);
    expect(e.basisNote).toMatch(/Diesel is not crude oil/);
  });

  it("applies a custom hedge ratio", () => {
    const e = profileExposure(
      {
        asset: "WTI",
        quantity: 158.987294928,
        unit: "L",
        direction: "cost-rises",
        horizonDays: 7,
        hedgeRatio: 0.8,
      },
      87,
    );
    expect(e.underlyingUnits).toBeCloseTo(0.8, 10);
  });

  it("converts tonnes of copper to pounds", () => {
    const e = profileExposure(
      { asset: "COPPER", quantity: 2, unit: "t", direction: "cost-rises", horizonDays: 60 },
      5.6,
    );
    expect(e.underlyingUnits).toBeCloseTo(2 * POUNDS_PER_TONNE, 6);
  });

  it("keeps SOL in SOL", () => {
    const e = profileExposure(
      { asset: "SOL", quantity: 120, unit: "SOL", direction: "value-falls", horizonDays: 14 },
      72.5,
    );
    expect(e.underlyingUnits).toBe(120);
    expect(e.notionalUsd).toBeCloseTo(8700, 6);
  });

  it("rejects bad input instead of guessing", () => {
    const base = {
      asset: "GOLD" as const,
      quantity: 1,
      unit: "g",
      direction: "value-falls" as const,
      horizonDays: 7,
    };
    expect(() => profileExposure({ ...base, unit: "barrels" }, 3600)).toThrow(ExposureError);
    expect(() => profileExposure({ ...base, quantity: 0 }, 3600)).toThrow(ExposureError);
    expect(() => profileExposure({ ...base, quantity: NaN }, 3600)).toThrow(ExposureError);
    expect(() => profileExposure({ ...base, horizonDays: -1 }, 3600)).toThrow(ExposureError);
    expect(() => profileExposure(base, 0)).toThrow(ExposureError);
    expect(() => profileExposure({ ...base, hedgeRatio: 99 }, 3600)).toThrow(ExposureError);
  });
});
