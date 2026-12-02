/**
 * Which source prices may count towards a settlement.
 *
 * A price counts only if the moment it was produced (`asOf`) lies in the window
 * [expiry - maxAgeBefore, expiry + maxLagAfter]:
 *  - not older than `maxAgeBefore` at expiry (a feed that last updated 16 minutes
 *    before expiry says nothing reliable about the price at expiry);
 *  - not later than `maxLagAfter` after expiry (a price read hours later is a
 *    different price).
 *
 * The test uses the price's own timestamp, not the time we read it. That is what
 * makes weekends and TradFi-closed gaps work: a market that closed just after
 * expiry keeps returning its last price, whose timestamp is still inside the
 * window, so it counts whenever it is read. A market that was already closed
 * or silent at expiry has no price inside the window and does not count.
 *
 * If fewer than two sources count, the market cannot auto-finalize and goes to
 * the 2-of-3 resolver set.
 */
import type { SourceKind } from "./chain/settler";

export interface FreshnessPolicy {
  /** Max seconds a price may predate expiry and still count, per source type. */
  maxAgeBeforeExpirySecs: Record<SourceKind, number>;
  /** Max seconds after expiry that a price's timestamp may be. */
  maxLagAfterExpirySecs: number;
  /** Tolerated clock skew for timestamps slightly in the future of our read. */
  clockSkewSecs: number;
}

export const DEFAULT_POLICY: FreshnessPolicy = {
  maxAgeBeforeExpirySecs: {
    // Phoenix updates continuously while its market is open.
    phoenixMark: 120,
    phoenixIndex: 120,
    // Pyth's sponsored push feeds update on deviation or heartbeat, not every second.
    pythPush: 300,
  },
  maxLagAfterExpirySecs: 1800,
  clockSkewSecs: 30,
};

/** Past this age after expiry the automated settler leaves a market for manual handling. */
export const MAX_AUTO_PROPOSE_AGE_SECS = 6 * 3600;

export interface SourceAssessment {
  counted: boolean;
  /** expiry - asOf, in seconds. Positive = price predates expiry; negative = after. */
  ageAtExpirySecs: number;
  /** fetchedAt - asOf, in seconds: how old the price was when we read it. */
  ageAtReadSecs: number;
  /** Plain-language reason, shown in the Settlement Court. */
  reason: string;
}

export function assessSource(
  kind: SourceKind,
  asOfSec: number,
  fetchedSec: number,
  expirySec: number,
  policy: FreshnessPolicy = DEFAULT_POLICY,
): SourceAssessment {
  const ageAtExpirySecs = Math.round(expirySec - asOfSec);
  const ageAtReadSecs = Math.round(fetchedSec - asOfSec);
  const maxBefore = policy.maxAgeBeforeExpirySecs[kind];
  const mins = (s: number) => `${Math.round(Math.abs(s) / 60)} min`;

  if (asOfSec > fetchedSec + policy.clockSkewSecs) {
    return {
      counted: false,
      ageAtExpirySecs,
      ageAtReadSecs,
      reason: "Timestamp is in the future; ignored.",
    };
  }
  if (ageAtExpirySecs > maxBefore) {
    return {
      counted: false,
      ageAtExpirySecs,
      ageAtReadSecs,
      reason: `Too old: last updated ${mins(ageAtExpirySecs)} before expiry (limit ${mins(maxBefore)}).`,
    };
  }
  if (-ageAtExpirySecs > policy.maxLagAfterExpirySecs) {
    return {
      counted: false,
      ageAtExpirySecs,
      ageAtReadSecs,
      reason: `Too late: this price is from ${mins(ageAtExpirySecs)} after expiry (limit ${mins(policy.maxLagAfterExpirySecs)}).`,
    };
  }
  return {
    counted: true,
    ageAtExpirySecs,
    ageAtReadSecs,
    reason:
      ageAtExpirySecs >= 0
        ? `Counted: updated ${mins(ageAtExpirySecs)} before expiry.`
        : `Counted: updated ${mins(ageAtExpirySecs)} after expiry.`,
  };
}
