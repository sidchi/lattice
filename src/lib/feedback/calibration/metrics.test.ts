import { describe, expect, it } from "vitest";

import { agreement, quadraticWeightedKappa, type ScorePair } from "./metrics";

const pairs = (list: [number, number][]): ScorePair[] =>
  list.map(([expected, actual]) => ({ expected, actual }));

describe("quadraticWeightedKappa", () => {
  it("is 1 for perfect agreement that uses more than one score", () => {
    expect(
      quadraticWeightedKappa(
        pairs([
          [1, 1],
          [3, 3],
          [5, 5],
        ]),
      ),
    ).toBe(1);
  });

  it("is 0 when the evaluator gives everything the same score", () => {
    // A constant grader carries no information, whatever the constant is.
    expect(
      quadraticWeightedKappa(
        pairs([
          [1, 3],
          [2, 3],
          [4, 3],
          [5, 3],
        ]),
      ),
    ).toBeCloseTo(0, 10);
  });

  it("is negative when the evaluator inverts the scale", () => {
    expect(
      quadraticWeightedKappa(
        pairs([
          [1, 5],
          [2, 4],
          [4, 2],
          [5, 1],
        ]),
      ),
    ).toBeCloseTo(-1, 10);
  });

  it("matches a hand-computed value", () => {
    // O = {(1,1),(2,3),(3,3),(4,5)}; Σw·O = (0 + 1 + 0 + 1) / 16 = 2/16.
    // Histograms: expected [1,1,1,1,0], actual [1,0,2,0,1], N = 4.
    // Σw·E = Σᵢⱼ (i−j)²/16 · eᵢ·aⱼ / 4 = 56/64.  κ = 1 − (2/16)/(56/64) = 6/7.
    expect(
      quadraticWeightedKappa(
        pairs([
          [1, 1],
          [2, 3],
          [3, 3],
          [4, 5],
        ]),
      ),
    ).toBeCloseTo(6 / 7, 10);
  });

  it("penalizes far misses more than near misses", () => {
    const near = pairs([
      [1, 2],
      [3, 3],
      [5, 4],
    ]);
    const far = pairs([
      [1, 4],
      [3, 3],
      [5, 2],
    ]);
    expect(quadraticWeightedKappa(near)!).toBeGreaterThan(quadraticWeightedKappa(far)!);
  });

  it("is undefined with no pairs or when chance agreement is already perfect", () => {
    expect(quadraticWeightedKappa([])).toBeNull();
    expect(
      quadraticWeightedKappa(
        pairs([
          [3, 3],
          [3, 3],
        ]),
      ),
    ).toBeNull();
  });

  it("rejects scores off the scale", () => {
    expect(() => quadraticWeightedKappa(pairs([[0, 3]]))).toThrow(RangeError);
    expect(() => quadraticWeightedKappa(pairs([[3, 2.5]]))).toThrow(RangeError);
  });
});

describe("agreement", () => {
  it("summarizes exact, within-one, MAE and signed bias", () => {
    const stats = agreement(
      pairs([
        [3, 3],
        [3, 4],
        [2, 4],
        [5, 3],
      ]),
    );
    expect(stats.n).toBe(4);
    expect(stats.exact).toBe(0.25);
    expect(stats.withinOne).toBe(0.5);
    expect(stats.mae).toBe((0 + 1 + 2 + 2) / 4);
    expect(stats.bias).toBe((0 + 1 + 2 - 2) / 4);
    expect(stats.qwk).not.toBeNull();
  });

  it("reports leniency as positive bias", () => {
    expect(
      agreement(
        pairs([
          [2, 4],
          [3, 5],
        ]),
      ).bias,
    ).toBe(2);
  });

  it("returns empty statistics for no pairs", () => {
    expect(agreement([])).toEqual({ n: 0, exact: 0, withinOne: 0, mae: 0, bias: 0, qwk: null });
  });

  it("rejects scores off the scale", () => {
    expect(() => agreement(pairs([[3, 6]]))).toThrow(RangeError);
  });
});
