import { render, screen } from "@testing-library/react";
import { notFound } from "next/navigation";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { requireUser } from "@/auth";
import { getPrisma } from "@/lib/db";
import { enqueueSessionFeedback } from "@/lib/feedback/jobs";
import { kickFeedbackWorker } from "@/app/practice/feedback-worker";
import { MAX_ATTEMPTS, runFeedbackJobs } from "@/lib/feedback/worker";
import { saveProgress, startSession, submitSession } from "@/lib/practice/service";
import { seedQuestionBank } from "@/lib/seed/seed";
import { createTestDatabase, type TestDatabase } from "@/test/db";
import { evaluationFor } from "@/test/feedback";

import PracticeSessionPage from "./page";

vi.mock("@/auth", () => ({ requireUser: vi.fn() }));
vi.mock("../actions", () => ({
  savePracticeAction: vi.fn(),
  submitPracticeAction: vi.fn(),
  requestFeedbackAction: vi.fn(),
}));
vi.mock(import("@/lib/db"), async (importOriginal) => ({
  ...(await importOriginal()),
  getPrisma: vi.fn(),
}));
vi.mock("@/app/practice/feedback-worker", () => ({ kickFeedbackWorker: vi.fn() }));
vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
  useRouter: () => ({ refresh: vi.fn() }),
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
  vi.mocked(kickFeedbackWorker).mockClear();
  vi.mocked(getPrisma).mockReturnValue(db.prisma);
  vi.mocked(requireUser).mockResolvedValue({
    id: userId,
    email: "ada@example.com",
    name: "Ada",
    image: null,
    demoExpiresAt: null,
  });
});

async function newSession(now?: Date): Promise<string> {
  const result = await startSession(
    db.prisma,
    userId,
    { mode: "question", question: "design-rate-limiter" },
    { now },
  );
  if (!result.ok) throw new Error(result.error);
  return result.value.id;
}

const page = (id: string, query: Record<string, string> = {}) =>
  PracticeSessionPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve(query) });

/** Stores feedback for every answer of a session, through the real queue and worker. */
async function withFeedback(id: string) {
  await enqueueSessionFeedback(db.prisma, userId, id);
  await runFeedbackJobs(db.prisma, {
    sessionId: id,
    evaluatorFor: () => ({
      id: "anthropic:test-model",
      evaluate: async (input) => evaluationFor(input.question.category, 4, "Good structure."),
    }),
  });
}

async function submittedSession(content = "Sliding window counters"): Promise<string> {
  const id = await newSession();
  const answer = await db.prisma.answer.findFirstOrThrow({ where: { sessionId: id } });
  await submitSession(db.prisma, userId, id, [{ answerId: answer.id, content, timeSpentSec: 60 }]);
  return id;
}

describe("PracticeSessionPage", () => {
  it("renders the timed runner for an in-progress session", async () => {
    const id = await newSession();
    render(await page(id));

    expect(requireUser).toHaveBeenCalledWith(`/practice/${id}`);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Mock interview");
    expect(
      screen.getByRole("heading", { name: "Design a distributed rate limiter" }),
    ).toBeVisible();
    expect(screen.getByRole("timer")).toHaveTextContent(/^4[45]:\d\d$/);
    expect(screen.getByLabelText("Your answer")).toBeInTheDocument();
  });

  it("renders a read-only review once submitted", async () => {
    const id = await newSession();
    const answer = await db.prisma.answer.findFirstOrThrow({ where: { sessionId: id } });
    await saveProgress(db.prisma, userId, id, [
      { answerId: answer.id, content: "Sliding window counters", timeSpentSec: 125 },
    ]);
    await submitSession(db.prisma, userId, id, []);

    render(await page(id));

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Session submitted");
    expect(screen.getByText("Sliding window counters")).toBeInTheDocument();
    expect(screen.getByText("Time spent: 2 min")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Design a distributed rate limiter" })).toHaveAttribute(
      "href",
      "/questions/design-rate-limiter",
    );
    expect(screen.queryByLabelText("Your answer")).not.toBeInTheDocument();
  });

  it("finalizes an expired session and shows the review", async () => {
    const id = await newSession(new Date("2020-01-01T00:00:00Z"));
    render(await page(id));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Session submitted");
    expect(screen.getByText("No answer written.")).toBeInTheDocument();
  });

  it("404s for a session owned by someone else", async () => {
    const id = await newSession();
    vi.mocked(requireUser).mockResolvedValue({
      id: "someone-else",
      email: "eve@example.com",
      name: null,
      image: null,
      demoExpiresAt: null,
    });
    await expect(page(id)).rejects.toThrow("NEXT_NOT_FOUND");
    expect(notFound).toHaveBeenCalled();
  });

  it("offers feedback for a submitted session that has none yet", async () => {
    const id = await submittedSession();
    render(await page(id));

    expect(screen.getByRole("button", { name: "Get feedback" })).toBeVisible();
    expect(screen.getByText("No feedback yet.")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Feedback" })).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(kickFeedbackWorker).not.toHaveBeenCalled();
  });

  it("shows stored feedback and offers to regenerate it", async () => {
    const id = await submittedSession();
    await withFeedback(id);
    render(await page(id));

    const panel = screen.getByRole("region", { name: "Feedback" });
    expect(panel).toHaveTextContent("Overall 4/5");
    expect(panel).toHaveTextContent("Good structure.");
    expect(panel).toHaveTextContent("Anthropic · test-model");
    expect(screen.getByRole("button", { name: "Regenerate feedback" })).toBeVisible();
    expect(screen.queryByText("No feedback yet.")).not.toBeInTheDocument();
  });

  it("shows progress instead of the button while feedback is pending, and kicks the worker", async () => {
    const id = await submittedSession();
    await enqueueSessionFeedback(db.prisma, userId, id);
    render(await page(id));

    expect(screen.getByRole("status")).toHaveTextContent("Generating feedback for 1 answer…");
    expect(screen.getByText("Queued for feedback…")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /feedback/ })).not.toBeInTheDocument();
    expect(kickFeedbackWorker).toHaveBeenCalledExactlyOnceWith(id);
  });

  it("keeps showing the previous feedback while it is regenerated", async () => {
    const id = await submittedSession();
    await withFeedback(id);
    await enqueueSessionFeedback(db.prisma, userId, id, { regenerate: true });
    await db.prisma.feedbackJob.updateMany({
      where: { answer: { sessionId: id } },
      data: { status: "RUNNING", attempts: 1, lockedUntil: new Date(Date.now() + 60_000) },
    });
    render(await page(id));

    expect(screen.getByText("Regenerating…")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Feedback" })).toHaveTextContent("Overall 4/5");
    expect(screen.getByRole("status")).toBeInTheDocument();
  });

  it("says when a failed attempt will be retried", async () => {
    const id = await submittedSession();
    await enqueueSessionFeedback(db.prisma, userId, id);
    await db.prisma.feedbackJob.updateMany({
      where: { answer: { sessionId: id } },
      data: { attempts: 1, runAt: new Date(Date.now() + 50_000), lastError: "boom" },
    });
    render(await page(id));

    expect(
      screen.getByText(
        `The last attempt failed; trying again in less than a minute (attempt 2 of ${MAX_ATTEMPTS}).`,
      ),
    ).toBeInTheDocument();
  });

  it("offers to try again once every attempt has failed", async () => {
    const id = await submittedSession();
    await enqueueSessionFeedback(db.prisma, userId, id);
    await db.prisma.feedbackJob.updateMany({
      where: { answer: { sessionId: id } },
      data: { status: "DEAD", attempts: MAX_ATTEMPTS, lastError: "EvaluationError: HTTP 503" },
    });
    render(await page(id));

    expect(
      screen.getByText(`Feedback couldn't be generated after ${MAX_ATTEMPTS} attempts.`, {
        exact: false,
      }),
    ).toBeInTheDocument();
    // The operator-facing error never reaches the page.
    expect(screen.queryByText(/HTTP 503/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Get feedback" })).toBeVisible();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(kickFeedbackWorker).not.toHaveBeenCalled();
  });

  it("explains a rate-limited feedback request", async () => {
    const id = await submittedSession();
    render(await page(id, { feedback: "rate_limited" }));
    expect(screen.getByRole("alert")).toHaveTextContent("used your feedback budget");
  });

  it("ignores unknown feedback codes", async () => {
    const id = await submittedSession();
    render(await page(id, { feedback: "<script>" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
