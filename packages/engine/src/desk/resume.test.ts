import { describe, expect, it } from "vitest";
import { resumeStatus, type PurchaseIntent } from "./resume";

const ticket = (strike: number, pre = 0n) => ({
  marketId: `m${strike}`,
  strike,
  side: "yes" as const,
  costRaw: "3000000",
  minOutputRaw: "7000000",
  payoffRaw: "7500000",
  preBalanceRaw: pre.toString(),
});
const intent: PurchaseIntent = {
  id: "i1",
  wallet: "w",
  createdAt: "2026-12-03T00:00:00Z",
  expiryTs: 1,
  preUsdcRaw: "100000000",
  maxCostRaw: "9000000",
  tickets: [ticket(60), ticket(61), ticket(62, 5_000_000n)],
  signatures: [],
};

describe("resumeStatus (finish a purchase that stopped part-way)", () => {
  it("nothing landed: every ticket is missing and nothing was paid", () => {
    const s = resumeStatus(intent, [0n, 0n, 5_000_000n], 100_000_000n);
    expect(s.missing.map((t) => t.ticket.strike)).toEqual([60, 61, 62]);
    expect(s.paidRaw).toBe(0n);
    expect(s.complete).toBe(false);
  });

  it("first transaction landed: only the unbought tickets are offered again", () => {
    // Tickets 60 and 61 were in the first transaction.
    const s = resumeStatus(intent, [7_400_000n, 7_400_000n, 5_000_000n], 94_000_000n);
    expect(s.held.map((t) => t.ticket.strike)).toEqual([60, 61]);
    expect(s.missing.map((t) => t.ticket.strike)).toEqual([62]);
    expect(s.paidRaw).toBe(6_000_000n);
    expect(s.remainingMaxRaw).toBe(3_000_000n);
  });

  it("tokens held before the purchase do not count as bought", () => {
    // Ticket 62 started with 5.0 and now has 5.0: not bought. 12.1 means 7.1 received: bought.
    expect(resumeStatus(intent, [0n, 0n, 5_000_000n], 100_000_000n).missing).toHaveLength(3);
    expect(
      resumeStatus(intent, [0n, 0n, 12_100_000n], 97_000_000n).held.map((t) => t.ticket.strike),
    ).toEqual([62]);
  });

  it("everything landed: complete, nothing to send, exact total paid", () => {
    const s = resumeStatus(intent, [7_300_000n, 7_300_000n, 12_300_000n], 91_000_000n);
    expect(s.complete).toBe(true);
    expect(s.missing).toEqual([]);
    expect(s.remainingMaxRaw).toBe(0n);
    expect(s.paidRaw).toBe(9_000_000n);
  });

  it("is stable when run twice (resuming never changes what is missing)", () => {
    const a = resumeStatus(intent, [7_400_000n, 0n, 5_000_000n], 97_000_000n);
    const b = resumeStatus(intent, [7_400_000n, 0n, 5_000_000n], 97_000_000n);
    expect(a.missing.map((t) => t.ticket.marketId)).toEqual(
      b.missing.map((t) => t.ticket.marketId),
    );
  });

  it("insists on one balance per ticket", () => {
    expect(() => resumeStatus(intent, [0n], 0n)).toThrow(RangeError);
  });
});
