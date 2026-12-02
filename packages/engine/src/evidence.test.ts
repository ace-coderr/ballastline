import { describe, expect, it } from "vitest";
import {
  canonicalJson,
  hashEvidence,
  priceToE6,
  verifyEvidence,
  type EvidenceSnapshot,
} from "./evidence";

const snap = (): EvidenceSnapshot => ({
  version: 2,
  market: "3F73gAB7cthyftYtK6Ea9bFyHYhke67g5y5MQs5Y5uSJ",
  underlying: "GOLD",
  strikeE6: "3640000000",
  comparator: "above",
  expiryTs: 1796229135,
  toleranceBps: 100,
  sources: [
    {
      kind: "phoenixMark",
      source: "Phoenix mark price (GOLD)",
      url: "https://perp-api.phoenix.trade/v1/market/GOLD/mark-price",
      priceE6: "3644100000",
      asOf: "2026-12-02T16:32:20.000Z",
      fetchedAt: "2026-12-02T16:32:21.000Z",
      ageAtExpirySecs: -5,
      ageAtReadSecs: 1,
      counted: true,
      reason: "Counted: updated 0 min after expiry.",
    },
    {
      kind: "pythPush",
      source: "Pyth GOLD/USD push oracle",
      url: "https://explorer.solana.com/address/2uPQGpm8X4ZkxMHxrAW1QuhXcse1AHEgPih6Xp9NuEWW",
      priceE6: "3649560000",
      asOf: "2026-12-02T16:32:10.000Z",
      fetchedAt: "2026-12-02T16:32:21.000Z",
      ageAtExpirySecs: 5,
      ageAtReadSecs: 11,
      counted: true,
      reason: "Counted: updated 0 min before expiry.",
    },
  ],
  referencePriceE6: "3646830000",
  sourcesAgree: true,
  sourcesFresh: true,
  policy: {
    maxAgeBeforeExpirySecs: { phoenixMark: 120, phoenixIndex: 120, pythPush: 300 },
    maxLagAfterExpirySecs: 1800,
  },
  outcome: "yes",
});

describe("canonicalJson", () => {
  it("sorts keys and strips whitespace", () => {
    expect(canonicalJson({ b: 1, a: [true, null, "x"] })).toBe('{"a":[true,null,"x"],"b":1}');
  });
  it("is independent of key order", () => {
    expect(canonicalJson({ a: 1, b: { d: 2, c: 3 } })).toBe(
      canonicalJson({ b: { c: 3, d: 2 }, a: 1 }),
    );
  });
  it("rejects floats and non-finite numbers", () => {
    expect(() => canonicalJson({ a: 1.5 })).toThrow(TypeError);
    expect(() => canonicalJson({ a: NaN })).toThrow(TypeError);
    expect(() => canonicalJson({ a: 2 ** 60 })).toThrow(TypeError);
  });
  it("drops undefined fields like JSON does", () => {
    expect(canonicalJson({ a: 1, b: undefined })).toBe('{"a":1}');
  });
});

describe("hashEvidence", () => {
  it("is deterministic and 32 bytes", () => {
    const a = hashEvidence(snap());
    const b = hashEvidence(snap());
    expect(a.hashHex).toBe(b.hashHex);
    expect(a.hash.length).toBe(32);
    expect(a.hashHex).toMatch(/^[0-9a-f]{64}$/);
  });
  it("changes when any value changes", () => {
    const s = snap();
    const h = hashEvidence(s).hashHex;
    s.sources[0]!.priceE6 = "3644100001";
    expect(hashEvidence(s).hashHex).not.toBe(h);
  });
  it("verifies published JSON against the hash", () => {
    const { json, hashHex } = hashEvidence(snap());
    expect(verifyEvidence(json, hashHex)).toBe(true);
    expect(verifyEvidence(json.replace("GOLD", "SOL"), hashHex)).toBe(false);
    // Re-ordered / pretty-printed JSON still verifies because it is re-canonicalised.
    expect(verifyEvidence(JSON.stringify(JSON.parse(json), null, 2), hashHex)).toBe(true);
  });
  it("matches a known SHA-256 vector", () => {
    // sha256 of the canonical form of {"a":1}
    expect(hashEvidence({ a: 1 } as unknown as EvidenceSnapshot).hashHex).toBe(
      "015abd7f5cc57a2dd94b7590f04ad8084273905ee33ec5cebeae62276a97f862",
    );
  });
});

describe("priceToE6", () => {
  it("scales USD to micro-USD without float drift", () => {
    expect(priceToE6(3644.1)).toBe(3_644_100_000n);
    expect(priceToE6(5.6015)).toBe(5_601_500n);
    expect(() => priceToE6(0)).toThrow(RangeError);
    expect(() => priceToE6(NaN)).toThrow(RangeError);
  });
});
