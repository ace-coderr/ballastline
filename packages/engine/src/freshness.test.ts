import { describe, expect, it } from "vitest";
import { assessSource, DEFAULT_POLICY, type FreshnessPolicy } from "./freshness";

const EXPIRY = 1_796_232_379; // 2026-12-02T17:26:19Z

describe("assessSource", () => {
  it("counts a live price produced just after expiry", () => {
    const a = assessSource("phoenixMark", EXPIRY + 5, EXPIRY + 8, EXPIRY);
    expect(a.counted).toBe(true);
    expect(a.ageAtExpirySecs).toBe(-5);
    expect(a.ageAtReadSecs).toBe(3);
  });

  it("counts a price that was a minute old at expiry", () => {
    expect(assessSource("phoenixMark", EXPIRY - 60, EXPIRY + 4, EXPIRY).counted).toBe(true);
  });

  it("rejects the Pyth gold price that was 16 minutes old at expiry (the real run)", () => {
    const a = assessSource("pythPush", EXPIRY - 16 * 60 - 3, EXPIRY + 14, EXPIRY);
    expect(a.counted).toBe(false);
    expect(a.reason).toMatch(/Too old/);
  });

  it("uses a longer allowance for Pyth than for Phoenix", () => {
    const asOf = EXPIRY - 200;
    expect(assessSource("pythPush", asOf, EXPIRY + 5, EXPIRY).counted).toBe(true);
    expect(assessSource("phoenixMark", asOf, EXPIRY + 5, EXPIRY).counted).toBe(false);
  });

  it("rejects a live price read hours after expiry", () => {
    const hours3 = 3 * 3600;
    const a = assessSource("phoenixMark", EXPIRY + hours3, EXPIRY + hours3, EXPIRY);
    expect(a.counted).toBe(false);
    expect(a.reason).toMatch(/Too late/);
  });

  it("weekend gap: a market that closed 3 minutes after expiry still counts when read a day later", () => {
    const lastUpdateBeforeClose = EXPIRY + 180;
    const readSaturday = EXPIRY + 20 * 3600;
    const a = assessSource("phoenixMark", lastUpdateBeforeClose, readSaturday, EXPIRY);
    expect(a.counted).toBe(true);
    expect(a.ageAtReadSecs).toBe(20 * 3600 - 180);
  });

  it("weekend gap: a market already closed 10 minutes before expiry does not count", () => {
    const a = assessSource("phoenixMark", EXPIRY - 600, EXPIRY + 60, EXPIRY);
    expect(a.counted).toBe(false);
  });

  it("ignores timestamps from the future beyond clock skew", () => {
    expect(assessSource("phoenixMark", EXPIRY + 500, EXPIRY + 100, EXPIRY).counted).toBe(false);
    expect(assessSource("phoenixMark", EXPIRY + 110, EXPIRY + 100, EXPIRY).counted).toBe(true);
  });

  it("honours a custom policy", () => {
    const strict: FreshnessPolicy = {
      ...DEFAULT_POLICY,
      maxAgeBeforeExpirySecs: { phoenixMark: 10, phoenixIndex: 10, pythPush: 10 },
    };
    expect(assessSource("pythPush", EXPIRY - 60, EXPIRY + 1, EXPIRY, strict).counted).toBe(false);
  });

  it("boundaries are inclusive", () => {
    const m = DEFAULT_POLICY.maxAgeBeforeExpirySecs.pythPush;
    expect(assessSource("pythPush", EXPIRY - m, EXPIRY + 1, EXPIRY).counted).toBe(true);
    expect(assessSource("pythPush", EXPIRY - m - 1, EXPIRY + 1, EXPIRY).counted).toBe(false);
    const lag = DEFAULT_POLICY.maxLagAfterExpirySecs;
    expect(assessSource("phoenixMark", EXPIRY + lag, EXPIRY + lag, EXPIRY).counted).toBe(true);
    expect(assessSource("phoenixMark", EXPIRY + lag + 1, EXPIRY + lag + 1, EXPIRY).counted).toBe(
      false,
    );
  });
});
