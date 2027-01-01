// @vitest-environment node
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { enqueueSessionFeedback } from "@/lib/feedback/jobs";
import { seedQuestionBank } from "@/lib/seed/seed";
import { createTestDatabase, type TestDatabase } from "@/test/db";
import { fixedEvaluator } from "@/test/feedback";
import { createSession, DEFAULT_ANSWERS } from "@/test/sessions";

vi.mock(import("@/lib/db"), async (importOriginal) => ({
  ...(await importOriginal()),
  getPrisma: vi.fn(),
}));
vi.mock("@/lib/feedback/factory", () => ({ getEvaluatorFor: vi.fn(), getShadowFor: vi.fn() }));

const secret = "c".repeat(32);
let db: TestDatabase;

beforeAll(async () => {
  db = await createTestDatabase();
  await seedQuestionBank(db.prisma);
});

afterAll(async () => {
  await db.dispose();
});

/** env.ts caches the parsed environment per process, so each test loads fresh modules. */
async function loadRoute(cronSecret: string) {
  vi.resetModules();
  vi.stubEnv("CRON_SECRET", cronSecret);
  const { getPrisma } = await import("@/lib/db");
  vi.mocked(getPrisma).mockReturnValue(db.prisma);
  const { getEvaluatorFor } = await import("@/lib/feedback/factory");
  const { evaluator } = fixedEvaluator();
  vi.mocked(getEvaluatorFor).mockReturnValue(evaluator);
  return { ...(await import("./route")), evaluator };
}

function request(authorization?: string) {
  const headers = authorization ? { authorization } : undefined;
  return new NextRequest("http://localhost:3000/api/cron/feedback-jobs", { headers });
}

let users = 0;

/** `count` sessions of one answer each, every one owned by a different new user, all queued. */
async function queuedSessions(count: number) {
  const answerIds: string[] = [];
  for (let i = 0; i < count; i++) {
    users += 1;
    const email = `cron-${users}@example.com`;
    const owner = (await db.prisma.user.create({ data: { email } })).id;
    const session = await createSession(db.prisma, { owner, answers: [DEFAULT_ANSWERS[i]!] });
    await enqueueSessionFeedback(db.prisma, owner, session.id);
    answerIds.push(...session.answerIds);
  }
  return answerIds;
}

describe("GET /api/cron/feedback-jobs", () => {
  it("rejects requests without the cron secret and runs nothing", async () => {
    const answerIds = await queuedSessions(1);
    const { GET, evaluator } = await loadRoute(secret);

    expect((await GET(request())).status).toBe(401);
    expect((await GET(request("Bearer wrong"))).status).toBe(401);
    expect(evaluator.evaluate).not.toHaveBeenCalled();
    expect(
      await db.prisma.feedbackJob.count({
        where: { answerId: { in: answerIds }, status: "QUEUED" },
      }),
    ).toBe(1);
  });

  it("drains every user's due jobs for Vercel Cron", async () => {
    await db.prisma.feedbackJob.deleteMany();
    const answerIds = await queuedSessions(2);
    const { GET } = await loadRoute(secret);

    const response = await GET(request(`Bearer ${secret}`));

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ claimed: 2, succeeded: 2, retried: 0, dead: 0 });
    expect(await db.prisma.feedback.count({ where: { answerId: { in: answerIds } } })).toBe(2);
  });

  it("stays closed when CRON_SECRET is not configured", async () => {
    const { GET } = await loadRoute("");
    expect((await GET(request("Bearer "))).status).toBe(401);
  });
});
