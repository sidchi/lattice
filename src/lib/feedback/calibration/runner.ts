import type { QuestionCategory } from "@/generated/prisma/enums";
import { defaultTimeLimitSec, type QuestionSeed } from "@/lib/seed/schema";

import type { AnswerEvaluator, EvaluationInput } from "../evaluator";
import { validateEvaluation } from "../output";
import { dimensionLabel, MAX_SCORE, MIN_SCORE, overallScore, rubricFor } from "../rubric";
import type { GoldenCase } from "./golden-set";
import { agreement, type AgreementStats, type ScorePair } from "./metrics";

/**
 * Runs an {@link AnswerEvaluator} over the golden set and measures how closely it agrees with
 * the reference grades. The runner holds every evaluator to the same rules the feedback
 * service applies: output is validated against the rubric, and the overall score is computed
 * by Lattice from the dimension scores, never taken from the evaluator.
 */

export class GoldenSetError extends Error {
  constructor(readonly issues: readonly string[]) {
    super(`Invalid golden set:\n  - ${issues.join("\n  - ")}`);
    this.name = "GoldenSetError";
  }
}

/** A golden case joined with its seed question, ready to evaluate. */
export type ResolvedCase = GoldenCase & { input: EvaluationInput };

/**
 * Joins each case to its seed question and checks it can be scored: the question exists, the
 * grades were given against the current rubric version, and there is exactly one on-scale
 * grade per rubric dimension. Every problem is reported at once.
 *
 * The rubric-version check is what keeps calibration honest over time: after a rubric change,
 * old reference grades describe a different contract, so they must be re-graded rather than
 * silently compared.
 */
export function resolveGoldenSet(
  cases: readonly GoldenCase[],
  questions: readonly QuestionSeed[],
): ResolvedCase[] {
  const issues: string[] = [];
  const bySlug = new Map(questions.map((question) => [question.slug, question]));
  const seen = new Set<string>();
  const resolved: ResolvedCase[] = [];

  for (const goldenCase of cases) {
    const where = `case "${goldenCase.id}"`;
    if (seen.has(goldenCase.id)) issues.push(`${where}: duplicate id`);
    seen.add(goldenCase.id);

    const question = bySlug.get(goldenCase.questionSlug);
    if (!question) {
      issues.push(`${where}: unknown question "${goldenCase.questionSlug}"`);
      continue;
    }
    const rubric = rubricFor(question.category);
    if (goldenCase.rubricVersion !== rubric.version) {
      issues.push(
        `${where}: graded against ${question.category} rubric v${goldenCase.rubricVersion}, current is v${rubric.version}; re-grade it`,
      );
    }
    const keys = rubric.dimensions.map((dimension) => dimension.key);
    const graded = Object.keys(goldenCase.grades);
    const missing = keys.filter((key) => !graded.includes(key));
    const extra = graded.filter((key) => !keys.includes(key));
    if (missing.length > 0) issues.push(`${where}: missing grade(s) for ${missing.join(", ")}`);
    if (extra.length > 0) issues.push(`${where}: unknown dimension(s) ${extra.join(", ")}`);
    for (const [dimension, grade] of Object.entries(goldenCase.grades)) {
      if (!Number.isInteger(grade) || grade < MIN_SCORE || grade > MAX_SCORE) {
        issues.push(`${where}: grade ${grade} for ${dimension} is not on the 1-5 scale`);
      }
    }
    if (!goldenCase.answer.trim()) issues.push(`${where}: empty answer`);

    resolved.push({
      ...goldenCase,
      input: {
        question: {
          title: question.title,
          prompt: question.prompt,
          category: question.category,
          difficulty: question.difficulty,
          timeLimitSec:
            question.timeLimitSec ?? defaultTimeLimitSec(question.category, question.difficulty),
        },
        answer: { content: goldenCase.answer, timeSpentSec: goldenCase.timeSpentSec },
        rubric,
      },
    });
  }

  if (issues.length > 0) throw new GoldenSetError(issues);
  return resolved;
}

export type DimensionResult = { dimension: string; expected: number; actual: number };

export type CaseResult = {
  id: string;
  label: string;
  category: QuestionCategory;
  durationMs: number;
} & (
  | {
      status: "ok";
      scores: DimensionResult[];
      /** Rubric-weighted overall score from the reference grades and from the evaluator. */
      overall: { expected: number; actual: number };
    }
  | { status: "failed"; error: string }
);

export type RunOptions = {
  /** Cases evaluated at once. Keep it low for rate-limited providers. */
  concurrency?: number;
  /** Per-case budget, passed to the evaluator as an abort signal. */
  timeoutMs?: number;
  /** Called as each case finishes, for progress output. */
  onCase?: (result: CaseResult) => void;
  /** Injectable clock, for deterministic durations in tests. */
  now?: () => number;
};

async function runCase(
  evaluator: AnswerEvaluator,
  goldenCase: ResolvedCase,
  timeoutMs: number,
  now: () => number,
): Promise<CaseResult> {
  const { rubric } = goldenCase.input;
  const base = { id: goldenCase.id, label: goldenCase.label, category: rubric.category };
  const started = now();
  try {
    const raw = await evaluator.evaluate(goldenCase.input, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    const evaluation = validateEvaluation(raw, rubric);
    const actual = Object.fromEntries(evaluation.scores.map((s) => [s.dimension, s.score]));
    return {
      ...base,
      status: "ok",
      durationMs: now() - started,
      scores: rubric.dimensions.map(({ key }) => ({
        dimension: key,
        expected: goldenCase.grades[key]!,
        actual: actual[key]!,
      })),
      overall: {
        expected: overallScore(rubric, goldenCase.grades),
        actual: overallScore(rubric, actual),
      },
    };
  } catch (error) {
    return {
      ...base,
      status: "failed",
      durationMs: now() - started,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * Evaluates every case with bounded concurrency. A failing case (provider error, invalid
 * output, timeout) is recorded and counted, not thrown: one flaky call should not discard a
 * paid run. Results come back in case order regardless of completion order.
 */
export async function runCalibration(
  evaluator: AnswerEvaluator,
  cases: readonly ResolvedCase[],
  { concurrency = 3, timeoutMs = 90_000, onCase, now = Date.now }: RunOptions = {},
): Promise<CaseResult[]> {
  const results = new Array<CaseResult>(cases.length);
  let next = 0;
  const worker = async () => {
    while (next < cases.length) {
      const index = next++;
      const result = await runCase(evaluator, cases[index]!, timeoutMs, now);
      results[index] = result;
      onCase?.(result);
    }
  };
  const workers = Math.max(1, Math.min(concurrency, cases.length));
  await Promise.all(Array.from({ length: workers }, worker));
  return results;
}

export type Miss = {
  caseId: string;
  /** A rubric dimension key, or "overall". */
  dimension: string;
  expected: number;
  actual: number;
};

export type CalibrationSummary = {
  evaluator: string;
  cases: number;
  failures: { caseId: string; error: string }[];
  /** Every dimension score of every successful case. The headline numbers. */
  dimensions: AgreementStats;
  /** The rubric-weighted overall score per case: what the user sees first. */
  overall: AgreementStats;
  byCategory: { category: QuestionCategory; stats: AgreementStats }[];
  byDimension: { dimension: string; label: string; stats: AgreementStats }[];
  /** Largest disagreements, worst first, for a reader to inspect by hand. */
  largestMisses: Miss[];
};

const CATEGORY_ORDER: readonly QuestionCategory[] = ["SYSTEM_DESIGN", "BEHAVIORAL", "CODING"];

export function summarize(
  evaluatorId: string,
  results: readonly CaseResult[],
  { misses = 5 }: { misses?: number } = {},
): CalibrationSummary {
  const ok = results.filter((result) => result.status === "ok");
  const pairsOf = (rows: readonly DimensionResult[]): ScorePair[] =>
    rows.map(({ expected, actual }) => ({ expected, actual }));

  const byDimension = new Map<string, DimensionResult[]>();
  for (const result of ok) {
    for (const row of result.scores) {
      byDimension.set(row.dimension, [...(byDimension.get(row.dimension) ?? []), row]);
    }
  }

  const allMisses: Miss[] = ok.flatMap((result) => [
    { caseId: result.id, dimension: "overall", ...result.overall },
    ...result.scores.map((row) => ({ caseId: result.id, ...row })),
  ]);

  return {
    evaluator: evaluatorId,
    cases: results.length,
    failures: results.flatMap((result) =>
      result.status === "failed" ? [{ caseId: result.id, error: result.error }] : [],
    ),
    dimensions: agreement(pairsOf(ok.flatMap((result) => result.scores))),
    overall: agreement(ok.map((result) => result.overall)),
    byCategory: CATEGORY_ORDER.filter((category) =>
      results.some((result) => result.category === category),
    ).map((category) => ({
      category,
      stats: agreement(
        pairsOf(ok.filter((result) => result.category === category).flatMap((r) => r.scores)),
      ),
    })),
    byDimension: [...byDimension.entries()].map(([dimension, rows]) => ({
      dimension,
      label: dimensionLabel(dimension),
      stats: agreement(pairsOf(rows)),
    })),
    largestMisses: allMisses
      .filter((miss) => miss.actual !== miss.expected)
      // Worst first; ties go to over-scoring, the more harmful direction for practice.
      .sort(
        (a, b) =>
          Math.abs(b.actual - b.expected) - Math.abs(a.actual - a.expected) ||
          b.actual - b.expected - (a.actual - a.expected),
      )
      .slice(0, misses),
  };
}

/** Minimums a run must meet. Each is optional; checks apply to the per-dimension statistics. */
export type CalibrationThresholds = {
  minWithinOne?: number;
  minQwk?: number;
  /** Largest acceptable |bias| in points. */
  maxAbsBias?: number;
  /** Failed cases tolerated. Defaults to 0. */
  maxFailures?: number;
};

/** Returns one message per threshold the run misses; empty means it passes. */
export function checkThresholds(
  summary: CalibrationSummary,
  { minWithinOne, minQwk, maxAbsBias, maxFailures = 0 }: CalibrationThresholds,
): string[] {
  const { dimensions } = summary;
  const violations: string[] = [];
  if (summary.failures.length > maxFailures) {
    violations.push(`${summary.failures.length} case(s) failed (max ${maxFailures})`);
  }
  if (minWithinOne !== undefined && dimensions.withinOne < minWithinOne) {
    violations.push(
      `within-one agreement ${percent(dimensions.withinOne)} is below ${percent(minWithinOne)}`,
    );
  }
  if (minQwk !== undefined && (dimensions.qwk === null || dimensions.qwk < minQwk)) {
    violations.push(`QWK ${fixed(dimensions.qwk)} is below ${fixed(minQwk)}`);
  }
  if (maxAbsBias !== undefined && Math.abs(dimensions.bias) > maxAbsBias) {
    violations.push(`bias ${signed(dimensions.bias)} exceeds ±${fixed(maxAbsBias)}`);
  }
  return violations;
}

export function percent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

export function fixed(value: number | null, digits = 2): string {
  return value === null ? "n/a" : value.toFixed(digits);
}

export function signed(value: number, digits = 2): string {
  return `${value > 0 ? "+" : value < 0 ? "−" : "±"}${Math.abs(value).toFixed(digits)}`;
}
