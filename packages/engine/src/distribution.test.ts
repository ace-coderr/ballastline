import { describe, expect, it } from "vitest";
import { impliedDistribution, nonIncreasing } from "./distribution";

describe("nonIncreasing", () => {
  it("leaves a valid sequence alone", () => {
    expect(nonIncreasing([0.9, 0.5, 0.2])).toEqual({ fitted: [0.9, 0.5, 0.2], adjusted: 0 });
  });
  it("pools violating neighbours into their average", () => {
    const { fitted, adjusted } = nonIncreasing([0.5, 0.3, 0.4, 0.1]);
    expect(fitted[0]).toBeCloseTo(0.5);
    expect(fitted[1]).toBeCloseTo(0.35);
    expect(fitted[2]).toBeCloseTo(0.35);
    expect(fitted[3]).toBeCloseTo(0.1);
    expect(adjusted).toBe(2);
  });
});

describe("impliedDistribution", () => {
  const q = [
    { strike: 3600, probAbove: 0.8 },
    { strike: 3640, probAbove: 0.5 },
    { strike: 3680, probAbove: 0.2 },
  ];
  const d = impliedDistribution(q);

  it("makes bins that sum to one", () => {
    expect(d.bins.reduce((s, b) => s + b.probability, 0)).toBeCloseTo(1, 12);
    expect(d.bins.map((b) => b.probability)).toEqual([
      expect.closeTo(0.2, 12),
      expect.closeTo(0.3, 12),
      expect.closeTo(0.3, 12),
      expect.closeTo(0.2, 12),
    ]);
  });
  it("reads the median off the 50% crossing", () => {
    expect(d.median).toBeCloseTo(3640, 9);
  });
  it("computes mass and mean inside the ladder", () => {
    expect(d.massInsideLadder).toBeCloseTo(0.6, 12);
    expect(d.meanInsideLadder).toBeCloseTo(3640, 9);
  });
  it("never produces a negative bin even from noisy, crossing quotes", () => {
    const noisy = impliedDistribution([
      { strike: 100, probAbove: 0.4 },
      { strike: 110, probAbove: 0.45 },
      { strike: 120, probAbove: 0.1 },
    ]);
    expect(noisy.bins.every((b) => b.probability >= -1e-12)).toBe(true);
    expect(noisy.adjustedRungs).toBe(2);
  });
  it("needs two rungs", () => {
    expect(() => impliedDistribution([{ strike: 1, probAbove: 0.5 }])).toThrow(RangeError);
  });
});
