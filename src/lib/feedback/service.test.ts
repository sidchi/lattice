// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { seedQuestionBank } from "@/lib/seed/seed";
import { createTestDatabase, type TestDatabase } from "@/test/db";
import { evaluationFor } from "@/test/feedback";

import {
  type AnswerEvaluator,
  type Evaluation,
  EvaluationError,
  type EvaluationInput,
} from "./evaluator";
import { HeuristicEvaluator } from "./heuristic";
import { RUBRICS } from "./rubric";
import { EMPTY_ANSWER_EVALUATOR_ID, generateSessionFeedback, getSessionFeedback } from "./service";
import type { BucketPolicy } from "./token-bucket";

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

beforeEach(() => {
  // Failure paths log the underlying error; keep test output clean.
  vi.spyOn(console, "error").mockImplementation(() => {});
});

type AnswerSpec = { question: string; content: string };

const DEFAULT_ANSWERS: AnswerSpec[] = [
  { question: "design-rate-limiter", content: "Token bucket in Redis, sharded by key." },
  { question: "tell-me-about-yourself", content: "I build payment systems." },
  { question: "two-sum", content: "Hash map of value to index, one pass, O(n)." },
];

/** A session for `userId`, submitted unless `inProgress`, with answers in the given order. */
async function createSession({
  answers = DEFAULT_ANSWERS,
  inProgress = false,
  owner = userId,
}: { answers?: AnswerSpec[]; inProgress?: boolean; owner?: string } = {}) {
  const questions = await db.prisma.question.findMany({
    where: { slug: { in: answers.map((answer) => answer.question) } },
    select: { id: true, slug: true },
  });
  const idFor = (slug: string) => questions.find((question) => question.slug === slug)!.id;
  const now = new Date();
  const session = await db.prisma.practiceSession.create({
    data: {
      userId: owner,
      timeLimitSec: 3_600,
      startedAt: now,
      status: inProgress ? "IN_PROGRESS" : "SUBMITTED",
      submittedAt: inProgress ? null : now,
      answers: {
        create: answers.map((answer, position) => ({
          questionId: idFor(answer.question),
          position,
          content: answer.content,
          timeSpentSec: 300,
        })),
      },
    },
    include: { answers: { orderBy: { position: "asc" } } },
  });
  return { id: session.id, answerIds: session.answers.map((answer) => answer.id) };
}

/** An evaluator that scores every dimension `score` and records its inputs. */
function fixedEvaluator(score = 4, id = "fake:model-1") {
  const inputs: EvaluationInput[] = [];
  const evaluator: AnswerEvaluator = {
    id,
    evaluate: vi.fn(async (input: EvaluationInput): Promise<Evaluation> => {
      inputs.push(input);
      return evaluationFor(input.question.category, score, `Scored ${score}.`);
    }),
  };
  return { evaluator, inputs };
}

describe("generateSessionFeedback", () => {
  it("evaluates every answer against its category's rubric and stores the result", async () => {
    const session = await createSession();
    const { evaluator, inputs } = fixedEvaluator(4);

    const result = await generateSessionFeedback(db.prisma, userId, session.id, evaluator);

    expect(result).toEqual({
      ok: true,
      value: session.answerIds.map((answerId) => ({ answerId, status: "created" })),
    });
    expect(inputs.map((input) => input.rubric.category).sort()).toEqual([
      "BEHAVIORAL",
      "CODING",
      "SYSTEM_DESIGN",
    ]);
    const design = inputs.find((input) => input.rubric.category === "SYSTEM_DESIGN")!;
    expect(design.question.title).toBe("Design a distributed rate limiter");
    expect(design.answer).toEqual({
      content: "Token bucket in Redis, sharded by key.",
      timeSpentSec: 300,
    });

    const stored = await db.prisma.feedback.findUniqueOrThrow({
      where: { answerId: session.answerIds[2]! },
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
    const session = await createSession({ answers: [DEFAULT_ANSWERS[2]!] });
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
    await generateSessionFeedback(db.prisma, userId, session.id, evaluator);
    const feedback = await getSessionFeedback(db.prisma, userId, session.id);
    // (1*2 + 4*5) / 7 = 3.14 → 3
    expect(feedback.get(session.answerIds[0]!)!.overallScore).toBe(3);
  });

  it("skips answers that already have feedback unless asked to regenerate", async () => {
    const session = await createSession();
    await generateSessionFeedback(db.prisma, userId, session.id, fixedEvaluator(2).evaluator);

    const second = fixedEvaluator(5);
    const again = await generateSessionFeedback(db.prisma, userId, session.id, second.evaluator);
    expect(again.ok && again.value.every((outcome) => outcome.status === "skipped")).toBe(true);
    expect(second.evaluator.evaluate).not.toHaveBeenCalled();

    const regenerated = await generateSessionFeedback(
      db.prisma,
      userId,
      session.id,
      second.evaluator,
      { regenerate: true },
    );
    expect(regenerated.ok && regenerated.value.every((o) => o.status === "created")).toBe(true);
    const feedback = await getSessionFeedback(db.prisma, userId, session.id);
    expect([...feedback.values()].map((view) => view.overallScore)).toEqual([5, 5, 5]);
    // Replaced, not duplicated: one feedback row and one score row per dimension.
    expect(await db.prisma.feedback.count({ where: { answerId: { in: session.answerIds } } })).toBe(
      3,
    );
    expect(
      await db.prisma.feedbackScore.count({
        where: { feedback: { answerId: session.answerIds[0]! } },
      }),
    ).toBe(RUBRICS.SYSTEM_DESIGN.dimensions.length);
  });

  it("keeps successful answers when another one fails, and retries only the failures", async () => {
    const session = await createSession();
    const flaky: AnswerEvaluator = {
      id: "fake:model-1",
      evaluate: vi.fn(async (input: EvaluationInput) => {
        if (input.rubric.category === "BEHAVIORAL") {
          throw new EvaluationError("HTTP 503", "provider_error");
        }
        return evaluationFor(input.question.category, 3);
      }),
    };

    const result = await generateSessionFeedback(db.prisma, userId, session.id, flaky);
    expect(result).toEqual({
      ok: true,
      value: [
        { answerId: session.answerIds[0], status: "created" },
        {
          answerId: session.answerIds[1],
          status: "failed",
          message: "Feedback could not be generated",
        },
        { answerId: session.answerIds[2], status: "created" },
      ],
    });
    expect(console.error).toHaveBeenCalledOnce();

    const { evaluator, inputs } = fixedEvaluator(4);
    await generateSessionFeedback(db.prisma, userId, session.id, evaluator);
    expect(inputs.map((input) => input.rubric.category)).toEqual(["BEHAVIORAL"]);
    expect((await getSessionFeedback(db.prisma, userId, session.id)).size).toBe(3);
  });

  it("keeps the previous feedback when regenerating fails", async () => {
    const session = await createSession({ answers: [DEFAULT_ANSWERS[0]!] });
    await generateSessionFeedback(db.prisma, userId, session.id, fixedEvaluator(4).evaluator);

    const failing: AnswerEvaluator = {
      id: "fake:model-1",
      evaluate: async () => {
        throw new EvaluationError("Reply is not valid JSON", "invalid_output");
      },
    };
    const result = await generateSessionFeedback(db.prisma, userId, session.id, failing, {
      regenerate: true,
    });
    expect(result.ok && result.value[0]!.status).toBe("failed");
    const kept = await getSessionFeedback(db.prisma, userId, session.id);
    expect(kept.get(session.answerIds[0]!)!.overallScore).toBe(4);
  });

  it("scores an empty answer without calling the evaluator", async () => {
    const session = await createSession({
      answers: [{ question: "design-rate-limiter", content: "   \n " }],
    });
    const { evaluator } = fixedEvaluator();

    await generateSessionFeedback(db.prisma, userId, session.id, evaluator);

    expect(evaluator.evaluate).not.toHaveBeenCalled();
    const view = (await getSessionFeedback(db.prisma, userId, session.id)).get(
      session.answerIds[0]!,
    )!;
    expect(view).toMatchObject({ overallScore: 1, evaluator: EMPTY_ANSWER_EVALUATOR_ID });
    expect(view.scores.every((score) => score.score === 1)).toBe(true);
  });

  /** An evaluator that blocks until released, so a test can act while it is "calling the model". */
  function blockingEvaluator(score = 3) {
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const running = new Promise<void>((resolve) => (started = resolve));
    const evaluator: AnswerEvaluator = {
      id: "fake:model-1",
      evaluate: vi.fn(async (input: EvaluationInput) => {
        started();
        await gate;
        return evaluationFor(input.question.category, score);
      }),
    };
    return { evaluator, running, release };
  }

  it("evaluates an answer once when two requests race for it", async () => {
    const session = await createSession({ answers: [DEFAULT_ANSWERS[0]!] });
    const answerId = session.answerIds[0]!;
    const slow = blockingEvaluator(3);

    const first = generateSessionFeedback(db.prisma, userId, session.id, slow.evaluator);
    await slow.running;

    // The second request finds the answer leased and does not pay for a duplicate call.
    const second = fixedEvaluator(5);
    await expect(
      generateSessionFeedback(db.prisma, userId, session.id, second.evaluator),
    ).resolves.toEqual({ ok: true, value: [{ answerId, status: "in_progress" }] });
    expect(second.evaluator.evaluate).not.toHaveBeenCalled();

    slow.release();
    await expect(first).resolves.toEqual({ ok: true, value: [{ answerId, status: "created" }] });
    expect(await db.prisma.feedbackLease.count({ where: { answerId } })).toBe(0);

    // Once the first request is done, a retry sees its result.
    await expect(
      generateSessionFeedback(db.prisma, userId, session.id, second.evaluator),
    ).resolves.toEqual({ ok: true, value: [{ answerId, status: "skipped" }] });
  });

  it("still relies on the unique constraint if feedback appears mid-evaluation", async () => {
    // E.g. this request's lease expired during a very slow call and another request stored
    // feedback in the meantime: the insert loses and reports `skipped`, never a second row.
    const session = await createSession({ answers: [DEFAULT_ANSWERS[0]!] });
    const answerId = session.answerIds[0]!;
    const slow = blockingEvaluator(3);

    const pending = generateSessionFeedback(db.prisma, userId, session.id, slow.evaluator);
    await slow.running;
    await db.prisma.feedback.create({
      data: { answerId, overallScore: 5, summary: "Stored by another request.", evaluator: "x" },
    });
    slow.release();

    await expect(pending).resolves.toEqual({ ok: true, value: [{ answerId, status: "skipped" }] });
    expect(await db.prisma.feedback.count({ where: { answerId } })).toBe(1);
    expect(console.error).not.toHaveBeenCalled();
  });

  it("releases every lease it took, even when evaluations fail", async () => {
    const session = await createSession();
    const failing: AnswerEvaluator = {
      id: "fake:model-1",
      evaluate: async () => {
        throw new EvaluationError("HTTP 503", "provider_error");
      },
    };
    await generateSessionFeedback(db.prisma, userId, session.id, failing);
    expect(
      await db.prisma.feedbackLease.count({ where: { answerId: { in: session.answerIds } } }),
    ).toBe(0);
  });

  it("refuses sessions that are still in progress", async () => {
    const session = await createSession({ inProgress: true });
    const { evaluator } = fixedEvaluator();
    await expect(
      generateSessionFeedback(db.prisma, userId, session.id, evaluator),
    ).resolves.toEqual({ ok: false, error: "not_submitted" });
    expect(evaluator.evaluate).not.toHaveBeenCalled();
  });

  it("finalizes an expired session first, then evaluates it", async () => {
    const session = await createSession({ inProgress: true, answers: [DEFAULT_ANSWERS[0]!] });
    const later = new Date(Date.now() + 2 * 3_600_000);
    const result = await generateSessionFeedback(
      db.prisma,
      userId,
      session.id,
      fixedEvaluator().evaluator,
      { now: later },
    );
    expect(result.ok).toBe(true);
    const row = await db.prisma.practiceSession.findUniqueOrThrow({ where: { id: session.id } });
    expect(row.status).toBe("SUBMITTED");
  });

  it("treats another user's session as not found", async () => {
    const session = await createSession();
    const { evaluator } = fixedEvaluator();
    await expect(
      generateSessionFeedback(db.prisma, otherUserId, session.id, evaluator),
    ).resolves.toEqual({ ok: false, error: "not_found" });
    await expect(
      generateSessionFeedback(db.prisma, userId, "missing-session", evaluator),
    ).resolves.toEqual({ ok: false, error: "not_found" });
    expect(evaluator.evaluate).not.toHaveBeenCalled();
  });

  it("works end to end with the offline heuristic", async () => {
    const session = await createSession();
    await generateSessionFeedback(db.prisma, userId, session.id, new HeuristicEvaluator());
    const feedback = await getSessionFeedback(db.prisma, userId, session.id);
    expect(feedback.size).toBe(3);
    for (const view of feedback.values()) expect(view.evaluator).toBe("heuristic-v1");
  });
});

describe("generateSessionFeedback with a budget", () => {
  // Three tokens, regaining one an hour: one full session, then a long wait.
  const POLICY: BucketPolicy = { capacity: 3, refillPerHour: 1 };
  let emails = 0;

  async function budgetUser(): Promise<string> {
    emails += 1;
    return (await db.prisma.user.create({ data: { email: `metered-${emails}@example.com` } })).id;
  }

  it("charges one token per answer sent to the evaluator; empty answers are free", async () => {
    const owner = await budgetUser();
    const session = await createSession({
      owner,
      answers: [DEFAULT_ANSWERS[0]!, { question: "two-sum", content: "  " }],
    });
    const now = new Date();

    const result = await generateSessionFeedback(
      db.prisma,
      owner,
      session.id,
      fixedEvaluator().evaluator,
      { budget: POLICY, now },
    );

    expect(result.ok && result.value.map((outcome) => outcome.status)).toEqual([
      "created",
      "created",
    ]);
    const bucket = await db.prisma.feedbackBudget.findUniqueOrThrow({ where: { userId: owner } });
    expect(bucket.tokens).toBe(2);
  });

  it("refuses the whole request when the budget is short, and evaluates nothing", async () => {
    const owner = await budgetUser();
    const now = new Date();
    const first = await createSession({ owner });
    await generateSessionFeedback(db.prisma, owner, first.id, fixedEvaluator().evaluator, {
      budget: POLICY,
      now,
    });

    const second = await createSession({ owner });
    const { evaluator } = fixedEvaluator();
    const result = await generateSessionFeedback(db.prisma, owner, second.id, evaluator, {
      budget: POLICY,
      now,
    });

    // Three answers need three tokens; at one an hour that is three hours away.
    expect(result).toEqual({
      ok: false,
      error: "rate_limited",
      retryAt: new Date(now.getTime() + 3 * 3_600_000),
    });
    expect(evaluator.evaluate).not.toHaveBeenCalled();
    expect(await db.prisma.feedback.count({ where: { answerId: { in: second.answerIds } } })).toBe(
      0,
    );
    // The leases taken before the budget check are given back.
    expect(
      await db.prisma.feedbackLease.count({ where: { answerId: { in: second.answerIds } } }),
    ).toBe(0);
  });

  it("does not charge for answers that already have feedback", async () => {
    const owner = await budgetUser();
    const now = new Date();
    const session = await createSession({ owner });
    await generateSessionFeedback(db.prisma, owner, session.id, fixedEvaluator().evaluator, {
      budget: POLICY,
      now,
    });

    // The bucket is empty, but a plain retry has nothing to evaluate, so it is not refused.
    const again = await generateSessionFeedback(
      db.prisma,
      owner,
      session.id,
      fixedEvaluator().evaluator,
      { budget: POLICY, now },
    );
    expect(again.ok && again.value.every((outcome) => outcome.status === "skipped")).toBe(true);

    // Regenerating does call the model, so it is metered.
    const regenerate = await generateSessionFeedback(
      db.prisma,
      owner,
      session.id,
      fixedEvaluator().evaluator,
      { budget: POLICY, now, regenerate: true },
    );
    expect(regenerate).toMatchObject({ ok: false, error: "rate_limited" });
  });

  it("does not charge for answers another request is already evaluating", async () => {
    const owner = await budgetUser();
    const now = new Date();
    const session = await createSession({ owner, answers: [DEFAULT_ANSWERS[0]!] });
    await db.prisma.feedbackLease.create({
      data: {
        answerId: session.answerIds[0]!,
        holder: "another-request",
        expiresAt: new Date(now.getTime() + 60_000),
      },
    });

    const result = await generateSessionFeedback(
      db.prisma,
      owner,
      session.id,
      fixedEvaluator().evaluator,
      { budget: POLICY, now },
    );
    expect(result.ok && result.value[0]!.status).toBe("in_progress");
    expect(await db.prisma.feedbackBudget.count({ where: { userId: owner } })).toBe(0);
  });
});

describe("getSessionFeedback", () => {
  it("returns scores in rubric order with labels", async () => {
    const session = await createSession({ answers: [DEFAULT_ANSWERS[2]!] });
    await generateSessionFeedback(db.prisma, userId, session.id, fixedEvaluator(4).evaluator);

    const view = (await getSessionFeedback(db.prisma, userId, session.id)).get(
      session.answerIds[0]!,
    )!;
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
    const session = await createSession({ answers: [DEFAULT_ANSWERS[2]!] });
    await generateSessionFeedback(db.prisma, userId, session.id, fixedEvaluator(4).evaluator);
    const feedback = await db.prisma.feedback.findUniqueOrThrow({
      where: { answerId: session.answerIds[0]! },
    });
    await db.prisma.feedbackScore.create({
      data: { feedbackId: feedback.id, dimension: "legacy_style", score: 2 },
    });

    const view = (await getSessionFeedback(db.prisma, userId, session.id)).get(
      session.answerIds[0]!,
    )!;
    expect(view.scores.at(-1)).toEqual({
      dimension: "legacy_style",
      label: "legacy_style",
      score: 2,
      comment: null,
    });
  });

  it("is scoped to the session's owner", async () => {
    const session = await createSession();
    await generateSessionFeedback(db.prisma, userId, session.id, fixedEvaluator().evaluator);
    expect((await getSessionFeedback(db.prisma, otherUserId, session.id)).size).toBe(0);
  });
});
