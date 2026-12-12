/**
 * Spaced-repetition scheduling for interview questions: a small variant of SM-2
 * (Woźniak, 1990), the algorithm behind most flashcard schedulers.
 *
 * Each question a user has practiced has a card holding an ease factor, the current interval
 * and a streak of successful reviews. Every scored attempt moves the card:
 *
 * - **Pass** (score 3 or more out of 5): the streak grows and the interval stretches, first to
 *   1 day, then 6, then `previous × ease`. Ease drifts up for strong answers and down for
 *   shaky ones, and never drops below {@link MIN_EASE}.
 * - **Lapse** (score 1 or 2): the streak resets and the question comes back the next day. As
 *   in SM-2, ease is left alone on a lapse, so one bad day does not permanently make a
 *   question "hard".
 *
 * Differences from textbook SM-2, all deliberate:
 *
 * - The 1-5 rubric score is used directly as the 0-5 recall quality, so the pass threshold is
 *   "3 out of 5". A 5-point rubric has no "total blackout", so quality 0 is never produced.
 * - A lapse is rescheduled for tomorrow, not "again in this session": an interview answer is
 *   long-form and re-asking it ten minutes later would test short-term memory, not recall.
 * - Intervals are capped at {@link MAX_INTERVAL_DAYS}: interview skills decay and questions
 *   get refreshed, so a year is the longest useful gap.
 *
 * Everything here is pure: the same inputs give the same card, which is what lets the service
 * rebuild a card by replaying history.
 */

export const MIN_EASE = 1.3;
export const INITIAL_EASE = 2.5;
export const MAX_INTERVAL_DAYS = 365;
/** Scores below this are lapses. */
export const PASS_SCORE = 3;

const DAY_MS = 86_400_000;

/** The scheduling state of one question for one user. */
export type CardState = {
  /** Multiplier applied to the interval after each pass. */
  ease: number;
  /** Days between the last review and the next one. */
  intervalDays: number;
  /** Consecutive passes since the last lapse. */
  repetitions: number;
  /** How many times the question has lapsed. */
  lapses: number;
  /** Total scored attempts. */
  reviews: number;
  lastScore: number;
  lastReviewedAt: Date;
  dueAt: Date;
};

export type ScoredAttempt = {
  /** Rubric score, 1-5. */
  score: number;
  /** When the answer was submitted: the review happened then, not when feedback arrived. */
  at: Date;
};

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}

/** The next card after one attempt. `previous` is `null` for the first attempt. */
export function review(previous: CardState | null, attempt: ScoredAttempt): CardState {
  const score = Math.min(5, Math.max(1, Math.round(attempt.score)));
  const base = previous ?? {
    ease: INITIAL_EASE,
    intervalDays: 0,
    repetitions: 0,
    lapses: 0,
    reviews: 0,
  };

  const common = { reviews: base.reviews + 1, lastScore: score, lastReviewedAt: attempt.at };

  if (score < PASS_SCORE) {
    return {
      ...common,
      ease: base.ease,
      intervalDays: 1,
      repetitions: 0,
      lapses: base.lapses + 1,
      dueAt: addDays(attempt.at, 1),
    };
  }

  const repetitions = base.repetitions + 1;
  const miss = 5 - score;
  const ease = Math.max(MIN_EASE, base.ease + (0.1 - miss * (0.08 + miss * 0.02)));
  const intervalDays = Math.min(
    MAX_INTERVAL_DAYS,
    repetitions === 1 ? 1 : repetitions === 2 ? 6 : Math.round(base.intervalDays * ease),
  );
  return {
    ...common,
    ease,
    intervalDays,
    repetitions,
    lapses: base.lapses,
    dueAt: addDays(attempt.at, intervalDays),
  };
}

/**
 * The card after a whole history of attempts, replayed oldest first. Attempts are sorted
 * here, so callers need not care about the order feedback happened to finish in. `null` for
 * an empty history.
 */
export function replay(attempts: readonly ScoredAttempt[]): CardState | null {
  return [...attempts]
    .sort((a, b) => a.at.getTime() - b.at.getTime())
    .reduce<CardState | null>((card, attempt) => review(card, attempt), null);
}

/** True when the card is due at `now`. */
export function isDue(card: Pick<CardState, "dueAt">, now: Date): boolean {
  return card.dueAt.getTime() <= now.getTime();
}
