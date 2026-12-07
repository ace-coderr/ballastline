import { describe, expect, it } from "vitest";
import { loadUsdcDripConfig, usdcDripDecision, type UsdcDripFacts } from "../src/usdc-drip";

const cfg = {
  amountRaw: 25_000_000n,
  dailyMax: 10,
  floorRaw: 50_000_000n,
  minPayerLamports: 10_000_000,
};
const ok: UsdcDripFacts = {
  enabled: true,
  walletUsdcRaw: 0n,
  walletUsdcHistory: false,
  potRaw: 300_000_000n,
  payerLamports: 500_000_000,
  sentToday: 0,
};
const reason = (f: Partial<UsdcDripFacts>) => {
  const d = usdcDripDecision({ ...ok, ...f }, cfg);
  return d.ok ? "ok" : d.reason;
};

describe("mock-USDC fallback policy", () => {
  it("pays a wallet that never held USDC", () => expect(reason({})).toBe("ok"));
  it("is off unless enabled", () => expect(reason({ enabled: false })).toBe("disabled"));
  it("refuses a wallet that holds USDC", () =>
    expect(reason({ walletUsdcRaw: 1n })).toBe("not_new"));
  it("refuses a wallet whose USDC account has history (bought, faucet, or this drip)", () =>
    expect(reason({ walletUsdcHistory: true })).toBe("not_new"));
  it("stops at 10 a day", () => {
    expect(reason({ sentToday: 9 })).toBe("ok");
    expect(reason({ sentToday: 10 })).toBe("daily_cap");
  });
  it("never takes the pot below $50", () => {
    expect(reason({ potRaw: 75_000_000n })).toBe("ok");
    expect(reason({ potRaw: 74_999_999n })).toBe("floor");
    expect(reason({ potRaw: 50_000_000n })).toBe("floor");
  });
  it("stops when the drip wallet cannot pay rent and fees", () =>
    expect(reason({ payerLamports: 9_999_999 })).toBe("floor"));
  it("pays at most $250 from a $300 pot", () => {
    let pot = 300_000_000n;
    let paid = 0n;
    for (let day = 0; day < 100; day++) {
      for (let n = 0; n < 10; n++) {
        if (reason({ potRaw: pot, sentToday: n }) !== "ok") break;
        pot -= cfg.amountRaw;
        paid += cfg.amountRaw;
      }
    }
    expect(paid).toBe(250_000_000n);
  });
  it("defaults to $25, 10 a day, $50 floor, on only with the SOL drip", () => {
    const off = loadUsdcDripConfig(
      { enabled: false, key: null, lamports: 0, dailyMax: 0, floorLamports: 0 },
      {},
    );
    expect(off.enabled).toBe(false);
    const on = loadUsdcDripConfig(
      { enabled: true, key: null, lamports: 0, dailyMax: 0, floorLamports: 0 },
      {},
    );
    expect([on.enabled, on.amountRaw, on.dailyMax, on.floorRaw]).toEqual([
      true,
      25_000_000n,
      10,
      50_000_000n,
    ]);
  });
});
