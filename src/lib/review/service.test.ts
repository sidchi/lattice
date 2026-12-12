// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { EMPTY_ANSWER_EVALUATOR_ID } from "@/lib/feedback/ids";
import { evaluateAndStore } from "@/lib/feedback/service";
import { seedQuestionBank } from "@/lib/seed/seed";
import { createTestDatabase, type TestDatabase } from "@/test/db";
import { fixedEvaluator } from "@/test/feedback";
import { createSession, evaluableAnswer } from "@/test/sessions";

import { getReviewSummary, pickDueQuestions, refreshReviewCard } from "./service";
import { addDays } from "./sm2";

let db: TestDatabase;
let ada: string;
let eve: string;
let questionId: string;

const SLUG = "design-rate-limiter";
const T0 = new Date("2026-12-01T09:00:00Z");

beforeAll(async () => {
  db = await createTestDatabase();
  await seedQuestionBank(db.prisma);
  questionId = (await db.prisma.question.findUniqueOrThrow({ where: { slug: SLUG } })).id;
});

afterAll(async () => {
  await db.dispose();
});

beforeEach(async () => {
  await db.prisma.user.deleteMany();
  ada = (await db.prisma.user.create({ data: { email: "ada@example.com" } })).id;
  eve = (await db.prisma.user.create({ data: { email: "eve@example.com" } })).id;
});

/** Answers `slug` in a session submitted at `submittedAt` and scores it `score` (or leaves it unscored). */
async function attempt(
  owner: string,
  submittedAt: Date,
  score: number | null,
  { slug = SLUG, content = "A real answer." } = {},
) {
  const { answerIds } = await createSession(db.prisma, {
    owner,
    answers: [{ question: slug, content }],
    submittedAt,
  });
  if (score !== null) {
    const { evaluator } = fixedEvaluator(score);
    await evaluateAndStore(db.prisma, await evaluableAnswer(db.prisma, answerIds[0]!), evaluator);
  }
  return answerIds[0]!;
}

const card = (owner: string, id = questionId) =>
  db.prisma.reviewCard.findUnique({
    where: { userId_questionId: { userId: owner, questionId: id } },
  });

describe("review cards follow stored feedback", () => {
  it("creates a card when the first scored answer's feedback is stored", async () => {
    await attempt(ada, T0, 4);

    expect(await card(ada)).toMatchObject({
      intervalDays: 1,
      repetitions: 1,
      reviews: 1,
      lastScore: 4,
      lastReviewedAt: T0,
      dueAt: addDays(T0, 1),
    });
  });

  it("schedules by when the answer was submitted, not when feedback arrived", async () => {
    const earlier = addDays(T0, -30);
    await attempt(ada, earlier, 5);
    expect((await card(ada))?.dueAt).toEqual(addDays(earlier, 1));
  });

  it("stretches the interval across successive passes", async () => {
    await attempt(ada, T0, 5);
    await attempt(ada, addDays(T0, 1), 5);
    expect(await card(ada)).toMatchObject({ reviews: 2, repetitions: 2, intervalDays: 6 });
  });

  it("sends a lapse back to tomorrow", async () => {
    await attempt(ada, T0, 5);
    await attempt(ada, addDays(T0, 1), 1);
    expect(await card(ada)).toMatchObject({
      repetitions: 0,
      lapses: 1,
      intervalDays: 1,
      dueAt: addDays(addDays(T0, 1), 1),
    });
  });

  it("does not double-count when feedback is regenerated", async () => {
    const answerId = await attempt(ada, T0, 2);
    expect(await card(ada)).toMatchObject({ lapses: 1, reviews: 1 });

    const { evaluator } = fixedEvaluator(5);
    await evaluateAndStore(db.prisma, await evaluableAnswer(db.prisma, answerId), evaluator, {
      replace: true,
    });

    expect(await card(ada)).toMatchObject({ lapses: 0, reviews: 1, lastScore: 5, repetitions: 1 });
  });

  it("gives the same card whatever order feedback finishes in", async () => {
    const first = await attempt(ada, T0, null);
    await attempt(ada, addDays(T0, 1), 5);
    // The later attempt's feedback lands first; the earlier one arrives afterwards.
    const { evaluator } = fixedEvaluator(5);
    await evaluateAndStore(db.prisma, await evaluableAnswer(db.prisma, first), evaluator);

    const inOrder = await card(ada);
    expect(inOrder).toMatchObject({ reviews: 2, repetitions: 2, intervalDays: 6 });
    expect(inOrder?.lastReviewedAt).toEqual(addDays(T0, 1));
  });

  it("ignores unanswered questions and unsubmitted sessions", async () => {
    await attempt(ada, T0, 4, { content: "" });
    expect(await card(ada)).toBeNull();
    const evaluators = await db.prisma.feedback.findMany({ select: { evaluator: true } });
    expect(evaluators.map((row) => row.evaluator)).toEqual([EMPTY_ANSWER_EVALUATOR_ID]);

    const { answerIds } = await createSession(db.prisma, {
      owner: ada,
      inProgress: true,
      answers: [{ question: SLUG, content: "draft" }],
    });
    const { evaluator } = fixedEvaluator(5);
    await evaluateAndStore(db.prisma, await evaluableAnswer(db.prisma, answerIds[0]!), evaluator);
    expect(await card(ada)).toBeNull();
  });

  it("keeps each user's cards separate", async () => {
    await attempt(ada, T0, 5);
    await attempt(eve, T0, 1);
    expect(await card(ada)).toMatchObject({ lastScore: 5, lapses: 0 });
    expect(await card(eve)).toMatchObject({ lastScore: 1, lapses: 1 });
  });

  it("deletes the card when no scored answer remains", async () => {
    await attempt(ada, T0, 4);
    await db.prisma.feedback.deleteMany();
    await refreshReviewCard(db.prisma, ada, questionId);
    expect(await card(ada)).toBeNull();
  });

  it("is idempotent", async () => {
    await attempt(ada, T0, 4);
    const before = await card(ada);
    await refreshReviewCard(db.prisma, ada, questionId);
    await refreshReviewCard(db.prisma, ada, questionId);
    expect(await card(ada)).toEqual({ ...before, updatedAt: expect.any(Date) });
  });

  it("is removed with its user", async () => {
    await attempt(ada, T0, 4);
    await db.prisma.user.delete({ where: { id: ada } });
    expect(await db.prisma.reviewCard.count({ where: { userId: ada } })).toBe(0);
  });
});

describe("getReviewSummary", () => {
  it("is empty for a user with no history", async () => {
    expect(await getReviewSummary(db.prisma, ada, { now: T0 })).toEqual({
      tracked: 0,
      dueCount: 0,
      due: [],
      nextDueAt: null,
    });
  });

  it("lists due questions oldest first and reports the next one coming", async () => {
    await attempt(ada, T0, 1, { slug: "two-sum" }); // due T0+1d
    await attempt(ada, addDays(T0, -2), 1, { slug: "tell-me-about-yourself" }); // due T0-1d
    await attempt(ada, addDays(T0, 1), 5); // due T0+2d

    const now = addDays(T0, 1);
    const summary = await getReviewSummary(db.prisma, ada, { now });

    expect(summary.tracked).toBe(3);
    expect(summary.dueCount).toBe(2);
    expect(summary.due.map((item) => item.slug)).toEqual(["tell-me-about-yourself", "two-sum"]);
    expect(summary.due[0]).toMatchObject({ lastScore: 1, lapses: 1, category: "BEHAVIORAL" });
    expect(summary.nextDueAt).toEqual(addDays(T0, 2));
  });

  it("limits the list but not the count", async () => {
    await attempt(ada, T0, 1, { slug: "two-sum" });
    await attempt(ada, T0, 1, { slug: "tell-me-about-yourself" });
    const summary = await getReviewSummary(db.prisma, ada, { now: addDays(T0, 5), limit: 1 });
    expect(summary.due).toHaveLength(1);
    expect(summary.dueCount).toBe(2);
  });

  it("only counts the user's own cards", async () => {
    await attempt(eve, T0, 1);
    expect((await getReviewSummary(db.prisma, ada, { now: addDays(T0, 5) })).tracked).toBe(0);
  });
});

describe("pickDueQuestions", () => {
  it("returns the most overdue questions first, up to count", async () => {
    await attempt(ada, T0, 1, { slug: "two-sum" });
    await attempt(ada, addDays(T0, -3), 1, { slug: "tell-me-about-yourself" });
    await attempt(ada, addDays(T0, 10), 5);

    const picked = await pickDueQuestions(db.prisma, ada, 5, addDays(T0, 2));
    const slugs = (
      await db.prisma.question.findMany({ where: { id: { in: picked.map((q) => q.id) } } })
    ).map((q) => q.slug);
    expect(picked).toHaveLength(2);
    expect(slugs.sort()).toEqual(["tell-me-about-yourself", "two-sum"]);
    expect(await pickDueQuestions(db.prisma, ada, 1, addDays(T0, 2))).toHaveLength(1);
  });
});
