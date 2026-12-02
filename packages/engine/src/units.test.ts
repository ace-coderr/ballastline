import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  amountAfterBuyFee,
  formatUnits,
  parseUnits,
  rawToUsdc,
  usdcToRaw,
  USDC_DECIMALS,
} from "./units";

describe("parseUnits / formatUnits", () => {
  it("converts human USDC to 6-decimal raw units", () => {
    expect(usdcToRaw("1")).toBe(1_000_000n);
    expect(usdcToRaw("0.000001")).toBe(1n);
    expect(usdcToRaw("12.5")).toBe(12_500_000n);
  });

  it("formats raw units without float error", () => {
    expect(rawToUsdc(1_000_000n)).toBe("1");
    expect(rawToUsdc(1n)).toBe("0.000001");
    expect(rawToUsdc(12_340_000n)).toBe("12.34");
    expect(rawToUsdc(-1_500_000n)).toBe("-1.5");
  });

  it("rejects malformed input and excess precision", () => {
    expect(() => parseUnits("1.0000001", USDC_DECIMALS)).toThrow(RangeError);
    expect(() => parseUnits("-1", USDC_DECIMALS)).toThrow(RangeError);
    expect(() => parseUnits("1e6", USDC_DECIMALS)).toThrow(RangeError);
    expect(() => parseUnits("", USDC_DECIMALS)).toThrow(RangeError);
  });

  it("round-trips any non-negative raw amount", () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 0n, max: 10n ** 18n }),
        fc.integer({ min: 0, max: 12 }),
        (n, d) => {
          expect(parseUnits(formatUnits(n, d), d)).toBe(n);
        },
      ),
    );
  });
});

describe("amountAfterBuyFee", () => {
  it("takes 2% off the gross amount", () => {
    expect(amountAfterBuyFee(100_000_000n)).toBe(98_000_000n);
  });

  it("never exceeds the gross amount and rounds down", () => {
    fc.assert(
      fc.property(fc.bigInt({ min: 0n, max: 10n ** 15n }), (g) => {
        const net = amountAfterBuyFee(g);
        expect(net <= g).toBe(true);
        expect(net * 10_000n <= g * 9_800n).toBe(true);
      }),
    );
  });
});
