// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { seedQuestionBank } from "@/lib/seed/seed";
import { createTestDatabase, type TestDatabase } from "@/test/db";
import { blockingEvaluator, fixedEvaluator } from "@/test/feedback";
import { createSession, DEFAULT_ANSWERS, evaluableAnswer } from "@/test/sessions";

import { type AnswerEvaluator, EvaluationError } from "./evaluator";
import { HeuristicEvaluator } from "./heuristic";
import { RUBRICS } from "./rubric";
import {
  EMPTY_ANSWER_EVALUATOR_ID,
  evaluateAndStore,
  getSessionFeedback,
  needsModel,
} from "./service";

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
