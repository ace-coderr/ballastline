/**
 * Settlement evidence: a canonical JSON snapshot of what the sources said, and
 * its SHA-256 hash (the value posted on chain). Shared by scripts and the UI so
 * anyone can recompute the hash from the published JSON.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

export interface EvidenceSource {
  kind: "phoenixMark" | "phoenixIndex" | "pythPush";
  /** Human-readable label. */
  source: string;
  /** Exact URL or account the value was read from. */
  url: string;
  /** Price in USD scaled by 1e6, as a decimal string. */
  priceE6: string;
  /** When the source says the price was produced (ISO 8601 UTC). */
  asOf: string;
  /** When we read it (ISO 8601 UTC). */
  fetchedAt: string;
  /** Seconds the price predated expiry when produced (negative = after expiry). */
  ageAtExpirySecs: number;
  /** Seconds old when we read it. */
  ageAtReadSecs: number;
  /** Whether this price counts as an independent, fresh source. */
  counted: boolean;
  /** Plain-language reason shown in the Settlement Court. */
  reason: string;
}

export interface EvidenceSnapshot {
  /** 2 adds per-source freshness (`counted`, ages) and `sourcesFresh`. */
  version: 2;
  /** pm-AMM market address (base58). */
  market: string;
  underlying: string;
  strikeE6: string;
  comparator: "above" | "below";
  expiryTs: number;
  toleranceBps: number;
  sources: EvidenceSource[];
  /** Average of the two attested prices, scaled 1e6. */
  referencePriceE6: string;
  sourcesAgree: boolean;
  /** True only when BOTH sources counted. False disables auto-finalize. */
  sourcesFresh: boolean;
  /** The freshness limits that were applied. */
  policy: {
    maxAgeBeforeExpirySecs: Record<string, number>;
    maxLagAfterExpirySecs: number;
  };
  outcome: "yes" | "no";
}

/**
 * Canonical JSON: object keys sorted, no whitespace, only strings, safe
 * integers, booleans, null, arrays and objects. Floats are rejected so two
 * implementations cannot disagree about number formatting.
 */
export function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "string":
      return JSON.stringify(value);
    case "boolean":
      return value ? "true" : "false";
    case "number":
      if (!Number.isSafeInteger(value)) {
        throw new TypeError(`canonicalJson: only safe integers allowed, got ${value}`);
      }
      return String(value);
    case "object": {
      if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
      const obj = value as Record<string, unknown>;
      const keys = Object.keys(obj)
        .filter((k) => obj[k] !== undefined)
        .sort();
      return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
    }
    default:
      throw new TypeError(`canonicalJson: unsupported type ${typeof value}`);
  }
}

export interface HashedEvidence {
  json: string;
  hashHex: string;
  hash: Uint8Array;
}

export function hashEvidence(snapshot: EvidenceSnapshot): HashedEvidence {
  const json = canonicalJson(snapshot);
  const hash = sha256(new TextEncoder().encode(json));
  return { json, hashHex: bytesToHex(hash), hash };
}

/** SHA-256 of a UTF-8 string, as bytes (used for counter-evidence documents). */
export function sha256Text(text: string): Uint8Array {
  return sha256(new TextEncoder().encode(text));
}

/** Verify published JSON against an on-chain hash (hex). */
export function verifyEvidence(json: string, expectedHashHex: string): boolean {
  const recomputed = bytesToHex(sha256(new TextEncoder().encode(canonicalJson(JSON.parse(json)))));
  return recomputed === expectedHashHex.toLowerCase();
}

/** USD price -> integer micro-USD. Rounds to nearest. */
export function priceToE6(usd: number): bigint {
  if (!Number.isFinite(usd) || usd <= 0) throw new RangeError("price must be positive");
  return BigInt(Math.round(usd * 1e6));
}
