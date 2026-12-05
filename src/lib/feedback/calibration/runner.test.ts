import { describe, expect, it } from "vitest";

import { questions } from "@/lib/seed/questions";
import { evaluationFor } from "@/test/feedback";

import type { AnswerEvaluator, Evaluation, EvaluationInput } from "../evaluator";
import { EvaluationError } from "../evaluator";
import { GOLDEN_SET, type GoldenCase } from "./golden-set";
import {
  checkThresholds,
  GoldenSetError,
  resolveGoldenSet,
  runCalibration,
  summarize,
} from "./runner";

const cases = resolveGoldenSet(GOLDEN_SET, questions);

/** Returns the reference grades back: a perfect evaluator. */
class OracleEvaluator implements AnswerEvaluator {
  readonly id = "oracle";
  async evaluate(input: EvaluationInput): Promise<Evaluation> {
    const golden = cases.find((c) => c.answer === input.answer.content)!;
    return {
      summary: "Matches the reference.",
      scores: input.rubric.dimensions.map(({ key }) => ({
        dimension: key,
        score: golden.grades[key]!,
        comment: "ok",
      })),
    };
  }
}

/** Scores everything the same. */
const constant = (score: number): AnswerEvaluator => ({
  id: `constant-${score}`,
  evaluate: async (input) => evaluationFor(input.question.category, score),
});

const sdCase: GoldenCase = {
  id: "sd-design-rate-limiter-test",
  questionSlug: "design-rate-limiter",
  rubricVersion: 1,
  label: "test",
  answer: "Token bucket in Redis.",
  timeSpentSec: 60,
  grades: { requirements: 1, architecture: 2, scalability: 2, tradeoffs: 2, communication: 2 },
};

describe("resolveGoldenSet", () => {
  it("joins cases to their seed question and the current rubric", () => {
    const [resolved] = resolveGoldenSet([sdCase], questions);
    expect(resolved!.input.question.title).toBe("Design a distributed rate limiter");
    expect(resolved!.input.question.timeLimitSec).toBe(45 * 60);
    expect(resolved!.input.rubric.category).toBe("SYSTEM_DESIGN");
    expect(resolved!.input.answer).toEqual({ content: "Token bucket in Redis.", timeSpentSec: 60 });
  });

  it("reports every problem at once", () => {
    const bad: GoldenCase[] = [
      { ...sdCase, questionSlug: "no-such-question" },
      { ...sdCase, id: "stale", rubricVersion: 0 },
      { ...sdCase, id: "grades", grades: { requirements: 6, architecture: 2, bogus: 3 } },
      { ...sdCase, id: "grades", answer: "  " },
    ];
    let error: unknown;
    try {
      resolveGoldenSet(bad, questions);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(GoldenSetError);
    expect((error as GoldenSetError).issues).toEqual([
      'case "sd-design-rate-limiter-test": unknown question "no-such-question"',
      'case "stale": graded against SYSTEM_DESIGN rubric v0, current is v1; re-grade it',
      'case "grades": missing grade(s) for scalability, tradeoffs, communication',
      'case "grades": unknown dimension(s) bogus',
      'case "grades": grade 6 for requirements is not on the 1-5 scale',
      'case "grades": duplicate id',
      'case "grades": empty answer',
    ]);
  });
});

describe("runCalibration", () => {
  it("scores a perfect evaluator as perfect", async () => {
    const summary = summarize("oracle", await runCalibration(new OracleEvaluator(), cases));
    expect(summary.failures).toEqual([]);
    expect(summary.dimensions).toMatchObject({ exact: 1, withinOne: 1, mae: 0, bias: 0, qwk: 1 });
    expect(summary.overall.qwk).toBe(1);
    expect(summary.largestMisses).toEqual([]);
  });

  it("gives a constant evaluator no credit beyond chance", async () => {
    const summary = summarize("constant-3", await runCalibration(constant(3), cases));
    expect(summary.dimensions.qwk).toBeCloseTo(0, 10);
  });

  it("computes the overall score itself from the dimension scores", async () => {
    const [result] = await runCalibration(constant(4), resolveGoldenSet([sdCase], questions));
    expect(result).toMatchObject({ status: "ok", overall: { expected: 2, actual: 4 } });
  });

  it("records provider errors, invalid output and timeouts per case without throwing", async () => {
    const [a, b, c] = cases;
    const evaluator: AnswerEvaluator = {
      id: "flaky",
      evaluate: async (input, options) => {
        if (input.answer.content === a!.answer) {
          throw new EvaluationError("HTTP 529 overloaded", "provider_error");
        }
        if (input.answer.content === b!.answer) {
          return { summary: "x", scores: [{ dimension: "nope", score: 3, comment: "x" }] };
        }
        await new Promise((_, reject) =>
          options!.signal!.addEventListener("abort", () => reject(options!.signal!.reason)),
        );
        throw new Error("unreachable");
      },
    };
    const results = await runCalibration(evaluator, [a!, b!, c!], { timeoutMs: 20 });
    expect(results.map((r) => r.status)).toEqual(["failed", "failed", "failed"]);
    expect(results[0]).toMatchObject({ error: "HTTP 529 overloaded" });
    expect(results[1]).toMatchObject({ error: expect.stringContaining("Unknown dimension") });
    expect(results[2]).toMatchObject({ error: expect.stringMatching(/timeout|aborted/i) });

    const summary = summarize("flaky", results);
    expect(summary.failures.map((f) => f.caseId)).toEqual([a!.id, b!.id, c!.id]);
    expect(summary.dimensions.n).toBe(0);
  });

  it("bounds concurrency and returns results in case order", async () => {
    let running = 0;
    let peak = 0;
    const evaluator: AnswerEvaluator = {
      id: "slow",
      evaluate: async (input) => {
        running++;
        peak = Math.max(peak, running);
        // Later cases finish first, to prove ordering does not depend on completion.
        await new Promise((resolve) =>
          setTimeout(resolve, 30 - (input.answer.content.length % 20)),
        );
        running--;
        return evaluationFor(input.question.category);
      },
    };
    const seen: string[] = [];
    const results = await runCalibration(evaluator, cases, {
      concurrency: 2,
      onCase: (result) => seen.push(result.id),
    });
    expect(peak).toBe(2);
    expect(results.map((r) => r.id)).toEqual(cases.map((c) => c.id));
    expect([...seen].sort()).toEqual(cases.map((c) => c.id).sort());
  });
});

describe("summarize", () => {
  it("breaks agreement down by category and dimension and ranks the worst misses", async () => {
    const summary = summarize("constant-5", await runCalibration(constant(5), cases));
    expect(summary.byCategory.map((c) => c.category)).toEqual([
      "SYSTEM_DESIGN",
      "BEHAVIORAL",
      "CODING",
    ]);
    const communication = summary.byDimension.find((d) => d.dimension === "communication")!;
    expect(communication.label).toBe("Communication");
    expect(communication.stats.n).toBe(cases.length);
    // Every case shares the communication dimension; the 1s are the worst 4-point misses.
    expect(summary.largestMisses).toHaveLength(5);
    expect(summary.largestMisses[0]).toMatchObject({ expected: 1, actual: 5 });
    expect(summary.dimensions.bias).toBeGreaterThan(0);
  });
});

describe("checkThresholds", () => {
  const base = summarize("oracle", []);
  const withStats = (stats: Partial<typeof base.dimensions>, failures = 0) => ({
    ...base,
    failures: Array.from({ length: failures }, (_, i) => ({ caseId: `c${i}`, error: "x" })),
    dimensions: { ...base.dimensions, n: 10, withinOne: 0.9, qwk: 0.7, bias: 0.2, ...stats },
  });

  it("passes when every threshold is met", () => {
    expect(
      checkThresholds(withStats({}), { minWithinOne: 0.8, minQwk: 0.6, maxAbsBias: 0.5 }),
    ).toEqual([]);
  });

  it("names each threshold that is missed", () => {
    expect(
      checkThresholds(withStats({ withinOne: 0.5, qwk: null, bias: -0.9 }, 2), {
        minWithinOne: 0.8,
        minQwk: 0.6,
        maxAbsBias: 0.5,
        maxFailures: 1,
      }),
    ).toEqual([
      "2 case(s) failed (max 1)",
      "within-one agreement 50% is below 80%",
      "QWK n/a is below 0.60",
      "bias −0.90 exceeds ±0.50",
    ]);
  });

  it("tolerates no failed cases by default", () => {
    expect(checkThresholds(withStats({}, 1), {})).toEqual(["1 case(s) failed (max 0)"]);
  });
});
