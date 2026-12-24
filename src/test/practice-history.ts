import type { PrismaClient } from "@/generated/prisma/client";
import { RUBRICS } from "@/lib/feedback/rubric";

const DAY_MS = 86_400_000;

/**
 * Gives `userId` `sessions` submitted practice sessions of three scored answers each, one per
 * day counting back from `now`, alternating between two evaluators so the history page's
 * "Scored by" filter appears. Needs the seeded question bank. Written directly, bypassing the
 * practice and feedback services, so a fixture of dozens of sessions is cheap to build.
 *
 * Shared by the query-budget tests and the Lighthouse fixture (scripts/perf/fixture.ts), so
 * the page that is measured for speed is the one that is measured for query count.
 */
export async function createPracticeHistory(
  prisma: PrismaClient,
  userId: string,
  sessions: number,
  now: Date,
): Promise<void> {
  const questions = await prisma.question.findMany({
    select: { id: true, category: true },
    orderBy: { slug: "asc" },
  });
  for (let n = 0; n < sessions; n += 1) {
    const submittedAt = new Date(now.getTime() - (n + 1) * DAY_MS);
    await prisma.practiceSession.create({
      data: {
        userId,
        status: "SUBMITTED",
        timeLimitSec: 3_600,
        startedAt: new Date(submittedAt.getTime() - 30 * 60_000),
        submittedAt,
        answers: {
          create: [0, 1, 2].map((position) => {
            const question = questions[(n * 3 + position) % questions.length]!;
            const score = 1 + ((n + position) % 5);
            return {
              questionId: question.id,
              position,
              content: "Sample answer.",
              timeSpentSec: 600,
              submittedAt,
              feedback: {
                create: {
                  overallScore: score,
                  summary: "Sample summary.",
                  evaluator: n % 2 === 0 ? "heuristic-v1" : "anthropic:model-a",
                  scores: {
                    create: RUBRICS[question.category].dimensions.map((dimension) => ({
                      dimension: dimension.key,
                      score,
                    })),
                  },
                },
              },
            };
          }),
        },
      },
    });
  }
}
