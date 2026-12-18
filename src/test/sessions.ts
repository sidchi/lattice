import type { PrismaClient } from "@/generated/prisma/client";
import type { EvaluableAnswer } from "@/lib/feedback/service";

export type AnswerSpec = { question: string; content: string };

/** One answer per category, so a session exercises every rubric. Needs the seeded bank. */
export const DEFAULT_ANSWERS: AnswerSpec[] = [
  { question: "design-rate-limiter", content: "Token bucket in Redis, sharded by key." },
  { question: "tell-me-about-yourself", content: "I build payment systems." },
  { question: "two-sum", content: "Hash map of value to index, one pass, O(n)." },
];

/**
 * A practice session owned by `owner`, submitted unless `inProgress`, with answers in the
 * given order. Written directly, bypassing the practice service, so tests control every field.
 */
export async function createSession(
  prisma: PrismaClient,
  {
    owner,
    answers = DEFAULT_ANSWERS,
    inProgress = false,
    submittedAt = new Date(),
  }: { owner: string; answers?: AnswerSpec[]; inProgress?: boolean; submittedAt?: Date },
): Promise<{ id: string; answerIds: string[] }> {
  const questions = await prisma.question.findMany({
    where: { slug: { in: answers.map((answer) => answer.question) } },
    select: { id: true, slug: true },
  });
  const idFor = (slug: string) => questions.find((question) => question.slug === slug)!.id;
  const now = submittedAt;
  const session = await prisma.practiceSession.create({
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

/** An answer loaded the way the feedback worker loads it. */
export async function evaluableAnswer(
  prisma: PrismaClient,
  answerId: string,
): Promise<EvaluableAnswer> {
  return prisma.answer.findUniqueOrThrow({
    where: { id: answerId },
    select: {
      id: true,
      content: true,
      timeSpentSec: true,
      runEvidence: true,
      question: {
        select: { title: true, prompt: true, category: true, difficulty: true, timeLimitSec: true },
      },
    },
  });
}
