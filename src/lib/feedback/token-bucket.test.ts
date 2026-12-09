import { describe, expect, it } from "vitest";

import {
  assertValidPolicy,
  balanceAt,
  type BucketPolicy,
  fullBucket,
  give,
  take,
} from "./token-bucket";

const POLICY: BucketPolicy = { capacity: 6, refillPerHour: 12 }; // one token every 5 minutes
const T0 = new Date("2026-12-06T12:00:00.000Z");
const minutes = (n: number) => new Date(T0.getTime() + n * 60_000);

describe("balanceAt", () => {
  it("accrues tokens continuously and caps at capacity", () => {
    const state = { tokens: 0, refilledAt: T0 };
    expect(balanceAt(state, POLICY, T0)).toBe(0);
    expect(balanceAt(state, POLICY, minutes(5))).toBeCloseTo(1);
    expect(balanceAt(state, POLICY, minutes(7.5))).toBeCloseTo(1.5);
    expect(balanceAt(state, POLICY, minutes(600))).toBe(6);
  });

  it("ignores time running backwards instead of draining the bucket", () => {
    expect(balanceAt({ tokens: 2, refilledAt: T0 }, POLICY, minutes(-30))).toBe(2);
  });
});

describe("take", () => {
  it("starts full, so a burst up to capacity is allowed", () => {
    let state = fullBucket(POLICY, T0);
    for (let i = 0; i < 6; i++) {
      const result = take(state, POLICY, 1, T0);
      expect(result.ok).toBe(true);
      if (result.ok) state = result.state;
    }
    expect(state.tokens).toBe(0);
    expect(take(state, POLICY, 1, T0).ok).toBe(false);
  });

  it("deducts the cost and stamps the refill time", () => {
    const result = take({ tokens: 1, refilledAt: T0 }, POLICY, 3, minutes(10));
    expect(result).toEqual({ ok: true, state: { tokens: 0, refilledAt: minutes(10) } });
  });

  it("says exactly when enough tokens will have accrued", () => {
    const result = take({ tokens: 0.5, refilledAt: T0 }, POLICY, 3, T0);
    // 2.5 tokens short at 12/hour = 12.5 minutes.
    expect(result).toEqual({ ok: false, available: 0, retryAt: minutes(12.5) });

    // Retrying at that moment succeeds.
    const later = take({ tokens: 0.5, refilledAt: T0 }, POLICY, 3, minutes(12.5));
    expect(later.ok).toBe(true);
  });

  it("does not consume anything when it refuses", () => {
    const state = { tokens: 1, refilledAt: T0 };
    const first = take(state, POLICY, 2, T0);
    const second = take(state, POLICY, 2, T0);
    expect(first).toEqual(second);
  });

  it("reports the whole tokens available on refusal", () => {
    const result = take({ tokens: 2.9, refilledAt: T0 }, POLICY, 3, T0);
    expect(result.ok === false && result.available).toBe(2);
  });

  it("lets a zero-cost request through without spending", () => {
    const result = take({ tokens: 0, refilledAt: T0 }, POLICY, 0, T0);
    expect(result).toEqual({ ok: true, state: { tokens: 0, refilledAt: T0 } });
  });

  it("rejects costs that are negative, fractional or larger than the bucket", () => {
    const state = fullBucket(POLICY, T0);
    expect(() => take(state, POLICY, -1, T0)).toThrow(RangeError);
    expect(() => take(state, POLICY, 1.5, T0)).toThrow(RangeError);
    expect(() => take(state, POLICY, 7, T0)).toThrow(/can never fit/);
  });
});

describe("give", () => {
  it("adds tokens on top of what accrued, and stamps the time", () => {
    const state = { tokens: 1, refilledAt: T0 };
    // One token accrues in five minutes; giving two more makes four.
    expect(give(state, POLICY, 2, minutes(5))).toEqual({ tokens: 4, refilledAt: minutes(5) });
  });

  it("never fills the bucket past capacity", () => {
    expect(give({ tokens: 5, refilledAt: T0 }, POLICY, 3, T0)).toEqual({
      tokens: 6,
      refilledAt: T0,
    });
  });

  it("undoes a take at the same instant exactly", () => {
    const taken = take(fullBucket(POLICY, T0), POLICY, 3, T0);
    if (!taken.ok) throw new Error("expected the take to succeed");
    expect(give(taken.state, POLICY, 3, T0)).toEqual(fullBucket(POLICY, T0));
  });

  it("rejects negative and fractional amounts", () => {
    expect(() => give(fullBucket(POLICY, T0), POLICY, -1, T0)).toThrow(RangeError);
    expect(() => give(fullBucket(POLICY, T0), POLICY, 0.5, T0)).toThrow(RangeError);
  });
});

describe("assertValidPolicy", () => {
  it("accepts a sensible policy", () => {
    expect(() => assertValidPolicy(POLICY)).not.toThrow();
  });

  it.each([
    { capacity: 0, refillPerHour: 1 },
    { capacity: Number.NaN, refillPerHour: 1 },
    { capacity: 3, refillPerHour: 0 },
    { capacity: 3, refillPerHour: Number.POSITIVE_INFINITY },
  ])("rejects %o", (policy) => {
    expect(() => assertValidPolicy(policy)).toThrow(RangeError);
  });
});
