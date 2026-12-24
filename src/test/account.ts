import type { PrismaClient } from "@/generated/prisma/client";

import { createSession } from "./sessions";

export type PopulatedUser = {
  id: string;
  sessionIds: string[];
  answerIds: string[];
};

/**
 * A user who owns something in every user-owned table: a submitted and an in-progress session,
 * feedback with per-dimension scores on every answer of the first one, a queued feedback job on
 * the in-progress session's answer, a rate-limit bucket and a review card. Needs the seeded bank.
 */
export async function createPopulatedUser(
  prisma: PrismaClient,
  email: string,
  { submittedAt = new Date("2026-12-01T10:00:00.000Z") }: { submittedAt?: Date } = {},
): Promise<PopulatedUser> {
  const user = await prisma.user.create({ data: { email, name: `Name of ${email}` } });
  const submitted = await createSession(prisma, { owner: user.id, submittedAt });
  const open = await createSession(prisma, {
    owner: user.id,
    inProgress: true,
    answers: [{ question: "two-sum", content: "draft" }],
  });

  for (const [index, answerId] of submitted.answerIds.entries()) {
    await prisma.feedback.create({
      data: {
        answerId,
        overallScore: 3 + (index % 2),
        summary: `summary ${index}`,
        evaluator: "heuristic-v1",
        latencyMs: 12,
        modelCalls: 0,
        scores: {
          create: [
            { dimension: "clarity", score: 3, comment: "ok" },
            { dimension: "depth", score: 4, comment: null },
          ],
        },
      },
    });
  }

  const now = new Date("2026-12-02T00:00:00.000Z");
  await prisma.feedbackJob.create({
    data: { answerId: open.answerIds[0]!, runAt: now, enqueuedAt: now, lastError: "operator-only" },
  });
  await prisma.feedbackBudget.create({ data: { userId: user.id, tokens: 3, refilledAt: now } });
  const twoSum = await prisma.question.findUniqueOrThrow({ where: { slug: "two-sum" } });
  await prisma.reviewCard.create({
    data: {
      userId: user.id,
      questionId: twoSum.id,
      ease: 2.5,
      intervalDays: 6,
      repetitions: 2,
      lapses: 0,
      reviews: 2,
      lastScore: 4,
      lastReviewedAt: submittedAt,
      dueAt: new Date(submittedAt.getTime() + 6 * 86_400_000),
    },
  });

  return {
    id: user.id,
    sessionIds: [submitted.id, open.id],
    answerIds: [...submitted.answerIds, ...open.answerIds],
  };
}

/** Row counts of every table a user can own rows in, for "nothing left behind" assertions. */
export async function ownedRowCounts(prisma: PrismaClient) {
  const [users, sessions, answers, feedback, scores, jobs, budgets, cards, questions] =
    await Promise.all([
      prisma.user.count(),
      prisma.practiceSession.count(),
      prisma.answer.count(),
      prisma.feedback.count(),
      prisma.feedbackScore.count(),
      prisma.feedbackJob.count(),
      prisma.feedbackBudget.count(),
      prisma.reviewCard.count(),
      prisma.question.count(),
    ]);
  return { users, sessions, answers, feedback, scores, jobs, budgets, cards, questions };
}
