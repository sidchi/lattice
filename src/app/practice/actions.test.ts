// @vitest-environment node
import { redirect } from "next/navigation";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { requireUser } from "@/auth";
import { getPrisma } from "@/lib/db";
import { kickFeedbackWorker } from "@/app/practice/feedback-worker";
import { runFeedbackJobs } from "@/lib/feedback/worker";
import { seedQuestionBank } from "@/lib/seed/seed";
import { createTestDatabase, type TestDatabase } from "@/test/db";
import { fixedEvaluator } from "@/test/feedback";

import {
  requestFeedbackAction,
  savePracticeAction,
  startPracticeAction,
  submitPracticeAction,
} from "./actions";

vi.mock("@/auth", () => ({ requireUser: vi.fn() }));
vi.mock(import("@/lib/db"), async (importOriginal) => ({
  ...(await importOriginal()),
  getPrisma: vi.fn(),
}));
vi.mock("@/app/practice/feedback-worker", () => ({ kickFeedbackWorker: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  }),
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

beforeEach(() => {
  vi.mocked(getPrisma).mockReturnValue(db.prisma);
  vi.mocked(requireUser).mockResolvedValue({
    id: userId,
    email: "ada@example.com",
    name: "Ada",
    image: null,
    demoExpiresAt: null,
  });
});

function form(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.append(key, value);
  return data;
}

/** Runs the start action and returns the session id it redirected to. */
async function start(entries: Record<string, string>): Promise<string> {
  await expect(startPracticeAction(form(entries))).rejects.toThrow(/NEXT_REDIRECT:\/practice\//);
  const url = vi.mocked(redirect).mock.lastCall![0];
  return url.split("/").pop()!;
}

describe("startPracticeAction", () => {
  it("requires a user", async () => {
    vi.mocked(requireUser).mockRejectedValue(new Error("NEXT_REDIRECT:/signin"));
    await expect(startPracticeAction(form({ mode: "random" }))).rejects.toThrow(
      "NEXT_REDIRECT:/signin",
    );
    expect(requireUser).toHaveBeenCalledWith("/practice");
  });

  it("starts a session for one question and redirects to it", async () => {
    const id = await start({ mode: "question", question: "design-payment-idempotency" });
    const session = await db.prisma.practiceSession.findUniqueOrThrow({
      where: { id },
      include: { answers: { include: { question: true } } },
    });
    expect(session.userId).toBe(userId);
    expect(session.answers.map((a) => a.question.slug)).toEqual(["design-payment-idempotency"]);
  });

  it("starts a random session with the requested number of questions", async () => {
    const id = await start({ mode: "random", category: "behavioral", difficulty: "", count: "3" });
    const answers = await db.prisma.answer.findMany({
      where: { sessionId: id },
      include: { question: true },
    });
    expect(answers).toHaveLength(3);
    expect(answers.every((a) => a.question.category === "BEHAVIORAL")).toBe(true);
  });

  it("starts a review session from due questions, or says nothing is due", async () => {
    await expect(startPracticeAction(form({ mode: "review" }))).rejects.toThrow(
      "NEXT_REDIRECT:/practice?error=nothing_due",
    );

    const question = await db.prisma.question.findUniqueOrThrow({
      where: { slug: "design-rate-limiter" },
    });
    const past = new Date(Date.now() - 86_400_000);
    await db.prisma.reviewCard.create({
      data: {
        userId,
        questionId: question.id,
        ease: 2.5,
        intervalDays: 1,
        repetitions: 0,
        lapses: 1,
        reviews: 1,
        lastScore: 1,
        lastReviewedAt: past,
        dueAt: past,
      },
    });

    const id = await start({ mode: "review" });
    const answers = await db.prisma.answer.findMany({
      where: { sessionId: id },
      include: { question: true },
    });
    expect(answers.map((a) => a.question.slug)).toEqual(["design-rate-limiter"]);
    await db.prisma.reviewCard.deleteMany();
  });

  it("redirects back with an error for invalid input or no match", async () => {
    await expect(startPracticeAction(form({ mode: "random", count: "9" }))).rejects.toThrow(
      "NEXT_REDIRECT:/practice?error=invalid",
    );
    await expect(
      startPracticeAction(form({ mode: "question", question: "no-such-question" })),
    ).rejects.toThrow("NEXT_REDIRECT:/practice?error=no_questions");
  });
});

describe("savePracticeAction / submitPracticeAction", () => {
  it("autosaves, then submits and redirects to the review", async () => {
    const id = await start({ mode: "question", question: "design-rate-limiter" });
    const { id: answerId } = await db.prisma.answer.findFirstOrThrow({ where: { sessionId: id } });

    const saved = await savePracticeAction(id, [
      { answerId, content: "Token bucket", timeSpentSec: 30 },
    ]);
    expect(saved).toMatchObject({ ok: true, savedAt: expect.any(String) });

    await expect(
      submitPracticeAction(id, [{ answerId, content: "Token bucket + Redis", timeSpentSec: 60 }]),
    ).rejects.toThrow(`NEXT_REDIRECT:/practice/${id}`);

    const session = await db.prisma.practiceSession.findUniqueOrThrow({
      where: { id },
      include: { answers: true },
    });
    expect(session.status).toBe("SUBMITTED");
    expect(session.answers[0]).toMatchObject({ content: "Token bucket + Redis", timeSpentSec: 60 });

    // Saving after submit is refused; submitting again just lands on the review.
    expect(await savePracticeAction(id, [])).toEqual({ ok: false, error: "not_in_progress" });
    await expect(submitPracticeAction(id, [])).rejects.toThrow(`NEXT_REDIRECT:/practice/${id}`);
  });

  it("validates arguments before touching the database", async () => {
    expect(await savePracticeAction("", [])).toEqual({ ok: false, error: "invalid_request" });
    expect(
      await savePracticeAction("s1", [{ answerId: "a", content: "x", timeSpentSec: -5 }]),
    ).toEqual({ ok: false, error: "invalid_request" });
    expect(await submitPracticeAction("s1", "not an array" as unknown as [])).toEqual({
      ok: false,
      error: "invalid_request",
    });
  });

  it("treats another user's session as not found", async () => {
    const id = await start({ mode: "question", question: "design-rate-limiter" });
    vi.mocked(requireUser).mockResolvedValue({
      id: "someone-else",
      email: "eve@example.com",
      name: null,
      image: null,
      demoExpiresAt: null,
    });
    expect(await savePracticeAction(id, [])).toEqual({ ok: false, error: "not_found" });
    expect(await submitPracticeAction(id, [])).toEqual({ ok: false, error: "not_found" });
  });
});

describe("requestFeedbackAction", () => {
  const evaluator = fixedEvaluator(4).evaluator;
  const drain = (sessionId: string) =>
    runFeedbackJobs(db.prisma, { sessionId, evaluatorFor: () => evaluator });

  beforeEach(() => {
    vi.mocked(kickFeedbackWorker).mockClear();
    evaluator.evaluate.mockClear();
  });

  async function submitted(): Promise<string> {
    const id = await start({ mode: "question", question: "design-rate-limiter" });
    const answer = await db.prisma.answer.findFirstOrThrow({ where: { sessionId: id } });
    await expect(
      submitPracticeAction(id, [
        { answerId: answer.id, content: "Token bucket per key in Redis.", timeSpentSec: 120 },
      ]),
    ).rejects.toThrow(/NEXT_REDIRECT/);
    return id;
  }

  const feedbackForm = (id: string, regenerate = false) =>
    form({ sessionId: id, ...(regenerate && { regenerate: "true" }) });
  const job = (sessionId: string) =>
    db.prisma.feedbackJob.findFirstOrThrow({ where: { answer: { sessionId } } });

  it("queues feedback, kicks the worker and goes straight back to the review", async () => {
    const id = await submitted();
    await expect(requestFeedbackAction(feedbackForm(id))).rejects.toThrow(
      new RegExp(`^NEXT_REDIRECT:/practice/${id}$`),
    );
    expect(requireUser).toHaveBeenLastCalledWith(`/practice/${id}`);
    expect(kickFeedbackWorker).toHaveBeenCalledExactlyOnceWith(id);
    // Nothing was evaluated during the request.
    expect(evaluator.evaluate).not.toHaveBeenCalled();
    expect(await job(id)).toMatchObject({ status: "QUEUED", regenerate: false });

    await drain(id);
    const feedback = await db.prisma.feedback.findFirstOrThrow({
      where: { answer: { sessionId: id } },
    });
    expect(feedback).toMatchObject({ overallScore: 4, evaluator: "fake:model-1" });
  });

  it("regenerates only when the form asks to", async () => {
    const id = await submitted();
    await expect(requestFeedbackAction(feedbackForm(id))).rejects.toThrow(/NEXT_REDIRECT/);
    await drain(id);
    vi.mocked(kickFeedbackWorker).mockClear();

    // Everything has feedback: nothing to queue, nothing to kick.
    await expect(requestFeedbackAction(feedbackForm(id))).rejects.toThrow(/NEXT_REDIRECT/);
    expect(kickFeedbackWorker).not.toHaveBeenCalled();
    expect(await job(id)).toMatchObject({ status: "SUCCEEDED" });

    await expect(requestFeedbackAction(feedbackForm(id, true))).rejects.toThrow(/NEXT_REDIRECT/);
    expect(kickFeedbackWorker).toHaveBeenCalledOnce();
    expect(await job(id)).toMatchObject({ status: "QUEUED", regenerate: true });
  });

  it("does not queue a second job while one is pending", async () => {
    const id = await submitted();
    await expect(requestFeedbackAction(feedbackForm(id))).rejects.toThrow(/NEXT_REDIRECT/);
    vi.mocked(kickFeedbackWorker).mockClear();

    await expect(requestFeedbackAction(feedbackForm(id, true))).rejects.toThrow(
      new RegExp(`^NEXT_REDIRECT:/practice/${id}$`),
    );
    expect(kickFeedbackWorker).not.toHaveBeenCalled();
    expect(await db.prisma.feedbackJob.count({ where: { answer: { sessionId: id } } })).toBe(1);
    expect(await job(id)).toMatchObject({ regenerate: false });
  });

  it("refuses a session that is still in progress", async () => {
    const id = await start({ mode: "question", question: "design-rate-limiter" });
    await expect(requestFeedbackAction(feedbackForm(id))).rejects.toThrow(
      `NEXT_REDIRECT:/practice/${id}?feedback=not_submitted`,
    );
    expect(kickFeedbackWorker).not.toHaveBeenCalled();
  });

  it("sends missing, malformed and foreign session ids to the practice page", async () => {
    await expect(requestFeedbackAction(form({}))).rejects.toThrow("NEXT_REDIRECT:/practice");
    expect(requireUser).toHaveBeenLastCalledWith("/practice/");
    await expect(requestFeedbackAction(form({ sessionId: "x".repeat(65) }))).rejects.toThrow(
      /^NEXT_REDIRECT:\/practice$/,
    );

    const id = await submitted();
    vi.mocked(requireUser).mockResolvedValue({
      id: "someone-else",
      email: "eve@example.com",
      name: null,
      image: null,
      demoExpiresAt: null,
    });
    await expect(requestFeedbackAction(feedbackForm(id))).rejects.toThrow(
      /^NEXT_REDIRECT:\/practice$/,
    );
    expect(await db.prisma.feedbackJob.count({ where: { answer: { sessionId: id } } })).toBe(0);
    expect(kickFeedbackWorker).not.toHaveBeenCalled();
  });

  it("meters requests with the configured budget and says when to come back", async () => {
    const id = await submitted();
    // An empty bucket as of now: with the default policy one token takes three minutes.
    await db.prisma.feedbackBudget.upsert({
      where: { userId },
      create: { userId, tokens: 0, refilledAt: new Date() },
      update: { tokens: 0, refilledAt: new Date() },
    });

    try {
      const redirected = await requestFeedbackAction(feedbackForm(id)).catch(
        (error: Error) => error.message,
      );
      const url = new URL(String(redirected).replace(/^NEXT_REDIRECT:/, ""), "http://x");
      expect(url.pathname).toBe(`/practice/${id}`);
      expect(url.searchParams.get("feedback")).toBe("rate_limited");
      const wait = Date.parse(url.searchParams.get("retryAt")!) - Date.now();
      expect(wait).toBeGreaterThan(2 * 60_000);
      expect(wait).toBeLessThanOrEqual(3 * 60_000);
      expect(await db.prisma.feedbackJob.count({ where: { answer: { sessionId: id } } })).toBe(0);
      expect(kickFeedbackWorker).not.toHaveBeenCalled();
    } finally {
      await db.prisma.feedbackBudget.deleteMany({ where: { userId } });
    }
  });
});
