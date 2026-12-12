import { describe, expect, it } from "vitest";

import {
  addDays,
  INITIAL_EASE,
  isDue,
  MAX_INTERVAL_DAYS,
  MIN_EASE,
  replay,
  review,
  type ScoredAttempt,
} from "./sm2";

const T0 = new Date("2026-12-01T09:00:00Z");
const attempt = (score: number, days = 0): ScoredAttempt => ({ score, at: addDays(T0, days) });

describe("review", () => {
  it("schedules a first pass for the next day", () => {
    const card = review(null, attempt(4));
    expect(card).toMatchObject({
      intervalDays: 1,
      repetitions: 1,
      lapses: 0,
      reviews: 1,
      lastScore: 4,
    });
    expect(card.dueAt).toEqual(addDays(T0, 1));
    expect(card.lastReviewedAt).toEqual(T0);
  });

  it("uses 1, 6, then interval × ease for consecutive passes", () => {
    const first = review(null, attempt(5));
    const second = review(first, attempt(5, 1));
    const third = review(second, attempt(5, 7));
    expect(first.intervalDays).toBe(1);
    expect(second.intervalDays).toBe(6);
    // Ease after three perfect answers: 2.5 + 3 × 0.1 = 2.8; 6 × 2.8 = 16.8 → 17.
    expect(third.ease).toBeCloseTo(2.8);
    expect(third.intervalDays).toBe(17);
    expect(third.dueAt).toEqual(addDays(addDays(T0, 7), 17));
  });

  it("raises ease for a 5, keeps it for a 4 and lowers it for a 3", () => {
    expect(review(null, attempt(5)).ease).toBeCloseTo(INITIAL_EASE + 0.1);
    expect(review(null, attempt(4)).ease).toBeCloseTo(INITIAL_EASE);
    expect(review(null, attempt(3)).ease).toBeCloseTo(INITIAL_EASE - 0.14);
  });

  it("never lets ease fall below the floor", () => {
    let card = review(null, attempt(3));
    for (let i = 1; i < 40; i++) card = review(card, attempt(3, i));
    expect(card.ease).toBe(MIN_EASE);
  });

  it.each([1, 2])(
    "treats a score of %i as a lapse: streak resets, due tomorrow, ease kept",
    (score) => {
      const passed = review(review(null, attempt(5)), attempt(5, 1));
      const lapsed = review(passed, attempt(score, 7));
      expect(lapsed).toMatchObject({
        repetitions: 0,
        intervalDays: 1,
        lapses: 1,
        reviews: 3,
        ease: passed.ease,
      });
      expect(lapsed.dueAt).toEqual(addDays(addDays(T0, 7), 1));
    },
  );

  it("starts the ladder over after a lapse", () => {
    const lapsed = review(review(null, attempt(5)), attempt(1, 1));
    const recovered = review(lapsed, attempt(4, 2));
    expect(recovered.repetitions).toBe(1);
    expect(recovered.intervalDays).toBe(1);
  });

  it("caps the interval", () => {
    let card = review(review(null, attempt(5)), attempt(5, 1));
    for (let i = 0; i < 12; i++) card = review(card, attempt(5, 10 + i));
    expect(card.intervalDays).toBe(MAX_INTERVAL_DAYS);
  });

  it("clamps out-of-range scores instead of producing nonsense", () => {
    expect(review(null, attempt(9)).lastScore).toBe(5);
    expect(review(null, attempt(-3)).lastScore).toBe(1);
    expect(review(null, attempt(3.6)).lastScore).toBe(4);
  });

  it("does not modify the previous card", () => {
    const previous = review(null, attempt(4));
    const snapshot = structuredClone(previous);
    review(previous, attempt(2, 1));
    expect(previous).toEqual(snapshot);
  });
});

describe("replay", () => {
  it("is null for no history", () => {
    expect(replay([])).toBeNull();
  });

  it("equals folding the attempts oldest first, whatever order they arrive in", () => {
    const history = [attempt(4, 0), attempt(2, 3), attempt(5, 4), attempt(5, 6)];
    const expected = history.reduce<ReturnType<typeof review> | null>(
      (card, a) => review(card, a),
      null,
    );
    expect(replay(history)).toEqual(expected);
    expect(replay([...history].reverse())).toEqual(expected);
  });
});

describe("isDue", () => {
  it("is due exactly at the due time and after", () => {
    const card = { dueAt: addDays(T0, 1) };
    expect(isDue(card, T0)).toBe(false);
    expect(isDue(card, addDays(T0, 1))).toBe(true);
    expect(isDue(card, addDays(T0, 2))).toBe(true);
  });
});
