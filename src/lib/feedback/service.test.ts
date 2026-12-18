// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { fingerprint } from "@/lib/coding/fingerprint";
import { seedQuestionBank } from "@/lib/seed/seed";
import { createTestDatabase, type TestDatabase } from "@/test/db";
import { blockingEvaluator, fixedEvaluator } from "@/test/feedback";
import { createSession, DEFAULT_ANSWERS, evaluableAnswer } from "@/test/sessions";
import { installTestTracing, parentSpanId } from "@/test/tracing";

import { type AnswerEvaluator, EvaluationError } from "./evaluator";
import { HeuristicEvaluator } from "./heuristic";
import { RUBRICS } from "./rubric";
import {
  EMPTY_ANSWER_EVALUATOR_ID,
  evaluateAndStore,
  getSessionFeedback,
  needsModel,
} from "./service";

const tracing = installTestTracing();
let db: TestDatabase;
let userId: string;
let otherUserId: string;

beforeAll(async () => {
  db = await createTestDatabase();
  await seedQuestionBank(db.prisma);
  userId = (await db.prisma.user.create({ data: { email: "ada@example.com" } })).id;
  otherUserId = (await db.prisma.user.create({ data: { email: "eve@example.com" } })).id;
});

afterAll(async () => {
  await db.dispose();
  await tracing.dispose();
});

const session = (answers = DEFAULT_ANSWERS) => createSession(db.prisma, { owner: userId, answers });

/** Evaluates every answer of a session with `evaluator`, as the worker would. */
async function evaluateAll(answerIds: string[], evaluator: AnswerEvaluator, replace = false) {
  for (const id of answerIds) {
    await evaluateAndStore(db.prisma, await evaluableAnswer(db.prisma, id), evaluator, { replace });
  }
}

describe("evaluateAndStore", () => {
  it("evaluates against the answer's category rubric and stores the result", async () => {
    const { answerIds } = await session();
    const { evaluator, inputs } = fixedEvaluator(4);

    for (const id of answerIds) {
      await expect(
        evaluateAndStore(db.prisma, await evaluableAnswer(db.prisma, id), evaluator),
      ).resolves.toBe("created");
    }

    expect(inputs.map((input) => input.rubric.category)).toEqual([
      "SYSTEM_DESIGN",
      "BEHAVIORAL",
      "CODING",
    ]);
    expect(inputs[0]!.question.title).toBe("Design a distributed rate limiter");
    expect(inputs[0]!.answer).toEqual({
      content: "Token bucket in Redis, sharded by key.",
      timeSpentSec: 300,
    });
    // Every call gets a deadline, so a hung provider can't hold a worker forever.
    const [, options] = evaluator.evaluate.mock.calls[0] as unknown[] as [
      unknown,
      { signal?: unknown },
    ];
    expect(options.signal).toBeInstanceOf(AbortSignal);

    const stored = await db.prisma.feedback.findUniqueOrThrow({
      where: { answerId: answerIds[2]! },
      include: { scores: true },
    });
    expect(stored).toMatchObject({
      overallScore: 4,
      summary: "Scored 4.",
      evaluator: "fake:model-1",
      rubricVersion: RUBRICS.CODING.version,
    });
    expect(stored.scores.map((score) => score.dimension).sort()).toEqual(
      RUBRICS.CODING.dimensions.map((dimension) => dimension.key).sort(),
    );
  });

  it("computes the overall score from weighted dimensions, not from the evaluator", async () => {
    const { id, answerIds } = await session([DEFAULT_ANSWERS[2]!]);
    const evaluator: AnswerEvaluator = {
      id: "fake:model-1",
      evaluate: async ({ rubric }) => ({
        summary: "Correct but unexplained.",
        scores: rubric.dimensions.map((dimension) => ({
          dimension: dimension.key,
          score: dimension.key === "correctness" ? 1 : 4,
          comment: "c",
        })),
      }),
    };
    await evaluateAll(answerIds, evaluator);
    const feedback = await getSessionFeedback(db.prisma, userId, id);
    // (1*2 + 4*5) / 7 = 3.14 → 3
    expect(feedback.get(answerIds[0]!)!.overallScore).toBe(3);
  });

  it("skips an answer that already has feedback unless asked to replace it", async () => {
    const { id, answerIds } = await session([DEFAULT_ANSWERS[0]!]);
    const answer = await evaluableAnswer(db.prisma, answerIds[0]!);
    await evaluateAndStore(db.prisma, answer, fixedEvaluator(2).evaluator);

    await expect(evaluateAndStore(db.prisma, answer, fixedEvaluator(5).evaluator)).resolves.toBe(
      "skipped",
    );
    expect((await getSessionFeedback(db.prisma, userId, id)).get(answer.id)!.overallScore).toBe(2);

    await expect(
      evaluateAndStore(db.prisma, answer, fixedEvaluator(5).evaluator, { replace: true }),
    ).resolves.toBe("created");
    expect((await getSessionFeedback(db.prisma, userId, id)).get(answer.id)!.overallScore).toBe(5);
    // Replaced, not duplicated: one feedback row and one score row per dimension.
    expect(await db.prisma.feedback.count({ where: { answerId: answer.id } })).toBe(1);
    expect(
      await db.prisma.feedbackScore.count({ where: { feedback: { answerId: answer.id } } }),
    ).toBe(RUBRICS.SYSTEM_DESIGN.dimensions.length);
  });

  it("throws when the evaluator fails, keeping any previous feedback", async () => {
    const { id, answerIds } = await session([DEFAULT_ANSWERS[0]!]);
    const answer = await evaluableAnswer(db.prisma, answerIds[0]!);
    await evaluateAndStore(db.prisma, answer, fixedEvaluator(4).evaluator);

    const failing: AnswerEvaluator = {
      id: "fake:model-1",
      evaluate: async () => {
        throw new EvaluationError("Reply is not valid JSON", "invalid_output");
      },
    };
    await expect(evaluateAndStore(db.prisma, answer, failing, { replace: true })).rejects.toThrow(
      EvaluationError,
    );
    expect((await getSessionFeedback(db.prisma, userId, id)).get(answer.id)!.overallScore).toBe(4);
  });

  it("scores an empty answer without calling the evaluator", async () => {
    const { id, answerIds } = await session([
      { question: "design-rate-limiter", content: "   \n " },
    ]);
    const { evaluator } = fixedEvaluator();

    await evaluateAll(answerIds, evaluator);

    expect(evaluator.evaluate).not.toHaveBeenCalled();
    const view = (await getSessionFeedback(db.prisma, userId, id)).get(answerIds[0]!)!;
    expect(view).toMatchObject({ overallScore: 1, evaluator: EMPTY_ANSWER_EVALUATOR_ID });
    expect(view.scores.every((score) => score.score === 1)).toBe(true);
  });

  it("relies on the unique constraint if feedback appears mid-evaluation", async () => {
    // E.g. a worker whose claim lapsed during a very slow call, while another worker stored
    // feedback: the insert loses and reports `skipped`, never a second row.
    const { answerIds } = await session([DEFAULT_ANSWERS[0]!]);
    const answerId = answerIds[0]!;
    const slow = blockingEvaluator(3);

    const pending = evaluateAndStore(
      db.prisma,
      await evaluableAnswer(db.prisma, answerId),
      slow.evaluator,
    );
    await slow.running;
    await db.prisma.feedback.create({
      data: { answerId, overallScore: 5, summary: "Stored by another worker.", evaluator: "x" },
    });
    slow.release();

    await expect(pending).resolves.toBe("skipped");
    expect(await db.prisma.feedback.count({ where: { answerId } })).toBe(1);
  });

  it("works end to end with the offline heuristic", async () => {
    const { id, answerIds } = await session();
    await evaluateAll(answerIds, new HeuristicEvaluator());
    const feedback = await getSessionFeedback(db.prisma, userId, id);
    expect(feedback.size).toBe(3);
    for (const view of feedback.values()) expect(view.evaluator).toBe("heuristic-v1");
  });
});

describe("evaluation cost accounting", () => {
  const usageOf = async (answerId: string) =>
    db.prisma.feedback.findUniqueOrThrow({
      where: { answerId },
      select: { latencyMs: true, modelCalls: true, inputTokens: true, outputTokens: true },
    });

  it("stores wall-clock latency, model calls and tokens with the feedback", async () => {
    const { answerIds } = await session([DEFAULT_ANSWERS[0]!]);
    const base = fixedEvaluator(4).evaluator;
    const metered: AnswerEvaluator = {
      id: base.id,
      evaluate: async (input) => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return {
          ...(await base.evaluate(input)),
          usage: { modelCalls: 2, inputTokens: 1_900, outputTokens: 340 },
        };
      },
    };

    await evaluateAll(answerIds, metered);

    const stored = await usageOf(answerIds[0]!);
    expect(stored).toMatchObject({ modelCalls: 2, inputTokens: 1_900, outputTokens: 340 });
    expect(stored.latencyMs).toBeGreaterThanOrEqual(15);
    expect(stored.latencyMs).toBeLessThan(5_000);
  });

  it("records zero model calls and null tokens for an evaluator that reports no usage", async () => {
    const { answerIds } = await session([DEFAULT_ANSWERS[0]!]);
    await evaluateAll(answerIds, new HeuristicEvaluator());

    expect(await usageOf(answerIds[0]!)).toMatchObject({
      modelCalls: 0,
      inputTokens: null,
      outputTokens: null,
    });
  });

  it("records an empty answer as free: no calls, no latency", async () => {
    const { answerIds } = await session([{ ...DEFAULT_ANSWERS[0]!, content: "   " }]);
    await evaluateAll(answerIds, fixedEvaluator(4).evaluator);

    expect(await usageOf(answerIds[0]!)).toEqual({
      latencyMs: 0,
      modelCalls: 0,
      inputTokens: null,
      outputTokens: null,
    });
  });

  it("wraps the evaluation in a span carrying the cost, without the answer text", async () => {
    tracing.reset();
    const { answerIds } = await session([DEFAULT_ANSWERS[0]!]);
    await evaluateAll(answerIds, fixedEvaluator(4).evaluator);

    const [span] = tracing.spansNamed("feedback.evaluate");
    expect(span!.attributes).toMatchObject({
      "lattice.answer_id": answerIds[0],
      "lattice.evaluator": "fake:model-1",
      "lattice.evaluation.model_calls": 0,
    });
    expect(JSON.stringify(span!.attributes)).not.toContain(DEFAULT_ANSWERS[0]!.content);
    expect(parentSpanId(span!)).toBeUndefined();
  });
});

describe("needsModel", () => {
  it("is true only for answers with text", () => {
    expect(needsModel({ content: "x" })).toBe(true);
    expect(needsModel({ content: " \n\t" })).toBe(false);
  });
});

describe("getSessionFeedback", () => {
  it("returns scores in rubric order with labels", async () => {
    const { id, answerIds } = await session([DEFAULT_ANSWERS[2]!]);
    await evaluateAll(answerIds, fixedEvaluator(4).evaluator);

    const view = (await getSessionFeedback(db.prisma, userId, id)).get(answerIds[0]!)!;
    expect(view.scores.map((score) => score.dimension)).toEqual(
      RUBRICS.CODING.dimensions.map((dimension) => dimension.key),
    );
    expect(view.scores[3]).toEqual({
      dimension: "edge_cases",
      label: "Edge cases & testing",
      score: 4,
      comment: "Comment on edge_cases.",
    });
  });

  it("sorts dimensions retired from the rubric last", async () => {
    const { id, answerIds } = await session([DEFAULT_ANSWERS[2]!]);
    await evaluateAll(answerIds, fixedEvaluator(4).evaluator);
    const feedback = await db.prisma.feedback.findUniqueOrThrow({
      where: { answerId: answerIds[0]! },
    });
    await db.prisma.feedbackScore.create({
      data: { feedbackId: feedback.id, dimension: "legacy_style", score: 2 },
    });

    const view = (await getSessionFeedback(db.prisma, userId, id)).get(answerIds[0]!)!;
    expect(view.scores.at(-1)).toEqual({
      dimension: "legacy_style",
      label: "legacy_style",
      score: 2,
      comment: null,
    });
  });

  it("is scoped to the session's owner", async () => {
    const { id, answerIds } = await session();
    await evaluateAll(answerIds, fixedEvaluator().evaluator);
    expect((await getSessionFeedback(db.prisma, otherUserId, id)).size).toBe(0);
  });
});

describe("example-run evidence", () => {
  const code = "const twoSum = (nums, target) => [0, 1];";
  const stored = (answerCode: string) =>
    JSON.stringify({
      codeFingerprint: fingerprint(answerCode),
      ranAt: "2026-12-18T04:00:00.000Z",
      status: "completed",
      total: 1,
      results: [
        { name: "basic", passed: true, input: "[[2,7],9]", expected: "[0,1]", actual: "[0,1]" },
      ],
    });

  async function codingAnswer(content: string, runEvidence: string | null) {
    const { answerIds } = await session([{ question: "two-sum", content }]);
    await db.prisma.answer.update({ where: { id: answerIds[0]! }, data: { runEvidence } });
    return evaluableAnswer(db.prisma, answerIds[0]!);
  }

  it("hands the evaluator the run of exactly this code", async () => {
    const answer = await codingAnswer(code, stored(code));
    const { evaluator, inputs } = fixedEvaluator(4);
    await evaluateAndStore(db.prisma, answer, evaluator);
    expect(inputs[0]?.answer.execution).toMatchObject({ status: "completed", total: 1 });
  });

  it("withholds a run of code that was edited afterwards", async () => {
    const answer = await codingAnswer(`${code} // edited`, stored(code));
    const { evaluator, inputs } = fixedEvaluator(4);
    await evaluateAndStore(db.prisma, answer, evaluator);
    expect(inputs[0]?.answer).not.toHaveProperty("execution");
  });

  it("passes no evidence for an answer that was never run", async () => {
    const answer = await codingAnswer(code, null);
    const { evaluator, inputs } = fixedEvaluator(4);
    await evaluateAndStore(db.prisma, answer, evaluator);
    expect(inputs[0]?.answer).not.toHaveProperty("execution");
  });
});
