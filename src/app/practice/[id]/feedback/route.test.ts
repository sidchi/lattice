// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { getCurrentUser } from "@/auth";
import { getPrisma } from "@/lib/db";
import { enqueueSessionFeedback } from "@/lib/feedback/jobs";
import { kickFeedbackWorker } from "@/app/practice/feedback-worker";
import { runFeedbackJobs } from "@/lib/feedback/worker";
import { seedQuestionBank } from "@/lib/seed/seed";
import { createTestDatabase, type TestDatabase } from "@/test/db";
import { fixedEvaluator } from "@/test/feedback";
import { createSession, DEFAULT_ANSWERS } from "@/test/sessions";

import { GET } from "./route";

vi.mock("@/auth", () => ({ getCurrentUser: vi.fn() }));
vi.mock("@/app/practice/feedback-worker", () => ({ kickFeedbackWorker: vi.fn() }));
vi.mock(import("@/lib/db"), async (importOriginal) => ({
  ...(await importOriginal()),
  getPrisma: vi.fn(),
}));

let db: TestDatabase;
let userId: string;

beforeAll(async () => {
  db = await createTestDatabase();
  await seedQuestionBank(db.prisma);
  userId = (await db.prisma.user.create({ data: { email: "ada@example.com" } })).id;
});

afterAll(async () => {
  await db.dispose();
});

const user = (id: string) => ({
  id,
  email: "ada@example.com",
  name: null,
  image: null,
  demoExpiresAt: null,
});

beforeEach(() => {
  vi.mocked(getPrisma).mockReturnValue(db.prisma);
  vi.mocked(getCurrentUser).mockResolvedValue(user(userId));
  vi.mocked(kickFeedbackWorker).mockClear();
});

const poll = (id: string) =>
  GET(new Request(`http://localhost/practice/${id}/feedback`), {
    params: Promise.resolve({ id }),
  });

describe("GET /practice/[id]/feedback", () => {
  it("reports pending progress, uncached, and kicks the session's worker", async () => {
    const session = await createSession(db.prisma, {
      owner: userId,
      answers: DEFAULT_ANSWERS.slice(0, 2),
    });
    await enqueueSessionFeedback(db.prisma, userId, session.id);

    const response = await poll(session.id);

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      pending: 2,
      answers: session.answerIds.map((answerId) => ({
        answerId,
        state: "queued",
        attempts: 0,
        nextAttemptAt: null,
      })),
    });
    expect(kickFeedbackWorker).toHaveBeenCalledExactlyOnceWith(session.id);
  });

  it("does not kick once nothing is pending", async () => {
    const session = await createSession(db.prisma, {
      owner: userId,
      answers: [DEFAULT_ANSWERS[0]!],
    });
    await enqueueSessionFeedback(db.prisma, userId, session.id);
    await runFeedbackJobs(db.prisma, {
      sessionId: session.id,
      evaluatorFor: () => fixedEvaluator().evaluator,
    });

    const body = await (await poll(session.id)).json();
    expect(body).toMatchObject({ pending: 0, answers: [{ state: "done" }] });
    expect(kickFeedbackWorker).not.toHaveBeenCalled();
  });

  it("is 401 when signed out and 404 for someone else's or a malformed session", async () => {
    const session = await createSession(db.prisma, { owner: userId });

    vi.mocked(getCurrentUser).mockResolvedValue(null);
    expect((await poll(session.id)).status).toBe(401);

    vi.mocked(getCurrentUser).mockResolvedValue(user("someone-else"));
    const foreign = await poll(session.id);
    expect(foreign.status).toBe(404);
    expect(await foreign.json()).toEqual({ error: "not_found" });

    vi.mocked(getCurrentUser).mockResolvedValue(user(userId));
    expect((await poll("x".repeat(65))).status).toBe(404);
    expect(kickFeedbackWorker).not.toHaveBeenCalled();
  });
});
