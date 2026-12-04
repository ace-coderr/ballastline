import { describe, expect, it } from "vitest";
import { dripDecision, type DripFacts } from "../src/drip";

const cfg = { lamports: 50_000_000, dailyMax: 20, floorLamports: 200_000_000 };
const ok: DripFacts = {
  enabled: true,
  walletLamports: 0,
  walletHasHistory: false,
  dripBalance: 1_000_000_000,
  sentToday: 0,
};
const reason = (f: Partial<DripFacts>) => {
  const d = dripDecision({ ...ok, ...f }, cfg);
  return d.ok ? "ok" : d.reason;
};

describe("SOL drip policy", () => {
  it("drips to a brand-new wallet", () => expect(reason({})).toBe("ok"));
  it("is off unless enabled", () => expect(reason({ enabled: false })).toBe("disabled"));
  it("refuses a wallet that already holds SOL", () =>
    expect(reason({ walletLamports: 1 })).toBe("not_new"));
  it("refuses a wallet with any history (once per wallet)", () =>
    expect(reason({ walletHasHistory: true })).toBe("not_new"));
  it("stops at the daily cap", () => {
    expect(reason({ sentToday: 19 })).toBe("ok");
    expect(reason({ sentToday: 20 })).toBe("daily_cap");
  });
  it("stops when the drip wallet would go below its floor", () => {
    expect(reason({ dripBalance: 250_000_000 })).toBe("ok");
    expect(reason({ dripBalance: 249_999_999 })).toBe("floor");
  });
});
