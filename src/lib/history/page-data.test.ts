// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { seedQuestionBank } from "@/lib/seed/seed";
import { createTestDatabase, type TestDatabase } from "@/test/db";

import { loadHistoryPage } from "./page-data";

let db: TestDatabase;
let userId: string;
const NOW = new Date("2026-12-20T12:00:00Z");

beforeAll(async () => {
  db = await createTestDatabase();
  await seedQuestionBank(db.prisma);
});
afterAll(async () => {
  await db.dispose();
});
beforeEach(async () => {
  await db.prisma.user.deleteMany();
  userId = (await db.prisma.user.create({ data: { email: "ada@example.com" } })).id;
});

async function scoredSession(submittedAt: Date, evaluator: string) {
  const question = await db.prisma.question.findUniqueOrThrow({
    where: { slug: "two-sum" },
    select: { id: true },
  });
  await db.prisma.practiceSession.create({
    data: {
      userId,
      status: "SUBMITTED",
      timeLimitSec: 600,
      startedAt: submittedAt,
      submittedAt,
      answers: {
        create: {
          questionId: question.id,
          position: 0,
          timeSpentSec: 60,
          feedback: {
            create: {
              overallScore: 3,
              summary: "Summary.",
              evaluator,
              scores: { create: [{ dimension: "correctness", score: 3 }] },
            },
          },
        },
      },
    },
  });
}

describe("loadHistoryPage", () => {
  it("counts a session abandoned in a closed tab, once, before reading", async () => {
    const question = await db.prisma.question.findUniqueOrThrow({
      where: { slug: "two-sum" },
      select: { id: true },
    });
    await db.prisma.practiceSession.create({
      data: {
        userId,
        timeLimitSec: 600,
        startedAt: new Date("2026-12-01T09:00:00Z"),
        answers: { create: [{ questionId: question.id, position: 0, timeSpentSec: 120 }] },
      },
    });

    const { summary, history } = await loadHistoryPage(db.prisma, userId, {}, NOW);
    expect(summary.sessionsCompleted).toBe(1);
    expect(history.total).toBe(1);
  });

  it("narrows progress, not the list, to an evaluator the user has", async () => {
    await scoredSession(new Date("2026-12-01T09:00:00Z"), "heuristic-v1");
    await scoredSession(new Date("2026-12-02T09:00:00Z"), "anthropic:model-a");

    const filtered = await loadHistoryPage(db.prisma, userId, { scoredBy: "heuristic-v1" }, NOW);
    expect(filtered.evaluator).toBe("heuristic-v1");
    expect(filtered.summary.answersScored).toBe(1);
    expect(filtered.history.total).toBe(2);
  });

  it("ignores an evaluator the user has no scores from", async () => {
    await scoredSession(new Date("2026-12-01T09:00:00Z"), "heuristic-v1");
    const view = await loadHistoryPage(db.prisma, userId, { scoredBy: "someone-else" }, NOW);
    expect(view.evaluator).toBeUndefined();
    expect(view.summary.answersScored).toBe(1);
  });
});
