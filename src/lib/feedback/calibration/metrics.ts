import { MAX_SCORE, MIN_SCORE } from "../rubric";

/**
 * Agreement statistics between a reference grader (the golden set) and an evaluator.
 *
 * Scores are ordinal integers on the shared 1-5 scale, so plain accuracy undersells near
 * misses and correlation ignores systematic offsets. The report therefore shows several
 * complementary numbers:
 *
 * - **exact** and **within-one** agreement: the share of scores that match, or are at most one
 *   point apart. Within-one is the number a candidate actually feels: a 3 for a 4 is a fair
 *   disagreement between two interviewers, a 2 for a 5 is not.
 * - **MAE** (mean absolute error) in points.
 * - **bias**: mean signed error (evaluator minus reference). Positive means the evaluator is
 *   lenient. A lenient grader is the worse failure for practice: it tells people they are ready
 *   when they are not.
 * - **quadratic weighted kappa** (QWK): Cohen's kappa with disagreements penalized by the square
 *   of their distance, corrected for the agreement two graders would reach by chance given how
 *   often each uses each score. 1 is perfect, 0 is chance level, below 0 is worse than chance.
 *   It is the standard metric for automated essay scoring, the closest established analogue.
 */

export type ScorePair = { expected: number; actual: number };

export type AgreementStats = {
  /** Number of score pairs the statistics were computed over. */
  n: number;
  exact: number;
  withinOne: number;
  mae: number;
  bias: number;
  /**
   * Quadratic weighted kappa, or `null` where it is undefined: no pairs, or both graders gave
   * one identical score to everything, so chance agreement is already perfect.
   */
  qwk: number | null;
};

const SCALE = MAX_SCORE - MIN_SCORE + 1;

function assertOnScale(score: number): void {
  if (!Number.isInteger(score) || score < MIN_SCORE || score > MAX_SCORE) {
    throw new RangeError(`Score ${score} is not an integer on the ${MIN_SCORE}-${MAX_SCORE} scale`);
  }
}

function mean(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

/**
 * Cohen's kappa with quadratic weights over the 1-5 scale:
 *
 *   κ = 1 − Σ wᵢⱼ·Oᵢⱼ / Σ wᵢⱼ·Eᵢⱼ,   wᵢⱼ = (i − j)² / (K − 1)²
 *
 * where O is the observed confusion matrix and E is the matrix expected by chance (the outer
 * product of the two graders' score histograms, scaled to the same total).
 */
export function quadraticWeightedKappa(pairs: readonly ScorePair[]): number | null {
  if (pairs.length === 0) return null;
  const observed = Array.from({ length: SCALE }, () => new Array<number>(SCALE).fill(0));
  const expectedHistogram = new Array<number>(SCALE).fill(0);
  const actualHistogram = new Array<number>(SCALE).fill(0);
  for (const { expected, actual } of pairs) {
    assertOnScale(expected);
    assertOnScale(actual);
    const i = expected - MIN_SCORE;
    const j = actual - MIN_SCORE;
    observed[i]![j]! += 1;
    expectedHistogram[i]! += 1;
    actualHistogram[j]! += 1;
  }

  let weightedObserved = 0;
  let weightedChance = 0;
  for (let i = 0; i < SCALE; i++) {
    for (let j = 0; j < SCALE; j++) {
      const weight = (i - j) ** 2 / (SCALE - 1) ** 2;
      weightedObserved += weight * observed[i]![j]!;
      weightedChance += (weight * expectedHistogram[i]! * actualHistogram[j]!) / pairs.length;
    }
  }
  if (weightedChance === 0) return null;
  return 1 - weightedObserved / weightedChance;
}

export function agreement(pairs: readonly ScorePair[]): AgreementStats {
  if (pairs.length === 0) {
    return { n: 0, exact: 0, withinOne: 0, mae: 0, bias: 0, qwk: null };
  }
  const errors = pairs.map(({ expected, actual }) => {
    assertOnScale(expected);
    assertOnScale(actual);
    return actual - expected;
  });
  return {
    n: pairs.length,
    exact: errors.filter((error) => error === 0).length / pairs.length,
    withinOne: errors.filter((error) => Math.abs(error) <= 1).length / pairs.length,
    mae: mean(errors.map(Math.abs)),
    bias: mean(errors),
    qwk: quadraticWeightedKappa(pairs),
  };
}
