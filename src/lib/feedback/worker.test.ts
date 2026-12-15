// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { seedQuestionBank } from "@/lib/seed/seed";
import { createTestDatabase, type TestDatabase } from "@/test/db";
import { blockingEvaluator, evaluationFor, fixedEvaluator } from "@/test/feedback";
import { createSession, DEFAULT_ANSWERS } from "@/test/sessions";
import { installTestTracing, parentSpanId } from "@/test/tracing";

import { type AnswerEvaluator, EvaluationError, type EvaluationInput } from "./evaluator";
import { enqueueSessionFeedback } from "./jobs";
import { getSessionFeedback } from "./service";
import {
  JOB_LOCK_MS,
  MAX_ATTEMPTS,
  RETRY_BASE_MS,
  RETRY_MAX_MS,
  retryDelayMs,
  runFeedbackJobs,
  type WorkerOptions,
} from "./worker";

const tracing = installTestTracing();
let db: TestDatabase;
let userId: string;

beforeAll(async () => {
  db = await createTestDatabase();
  await seedQuestionBank(db.prisma);
  userId = (await db.prisma.user.create({ data: { email: "ada@example.com" } })).id;
});

afterAll(async () => {
  await db.dispose();
  await tracing.dispose();
});

beforeEach(() => {
  // Failure paths log the underlying error; keep test output clean.
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

const T0 = new Date("2026-12-09T09:00:00.000Z");
const at = (ms: number) => new Date(T0.getTime() + ms);

/** A submitted session with a job queued for each answer at T0. */
async function queuedSession(answers = DEFAULT_ANSWERS, options: { regenerate?: boolean } = {}) {
  const session = await createSession(db.prisma, { owner: userId, answers });
  const result = await enqueueSessionFeedback(db.prisma, userId, session.id, {
    now: T0,
    ...options,
  });
  if (!result.ok) throw new Error(result.error);
  return session;
}

/** Runs the worker against one session at a fixed time, with no jitter. */
function run(
  sessionId: string,
  evaluator: AnswerEvaluator,
  { now = T0, ...options }: Partial<WorkerOptions> & { now?: Date } = {},
) {
  return runFeedbackJobs(db.prisma, {
    sessionId,
    evaluatorFor: () => evaluator,
    clock: () => now,
    random: () => 0,
    ...options,
  });
}

const failing = (
  kind: "provider_error" | "invalid_output" = "provider_error",
): AnswerEvaluator => ({
  id: "fake:model-1",
  evaluate: vi.fn(async () => {
    throw new EvaluationError("HTTP 503 from provider", kind);
  }),
});

const job = (answerId: string) => db.prisma.feedbackJob.findUniqueOrThrow({ where: { answerId } });

describe("retryDelayMs", () => {
  it("grows four-fold per failure, with jitter between half and all of each step", () => {
    expect(retryDelayMs(1, () => 0)).toBe(RETRY_BASE_MS / 2);
    expect(retryDelayMs(1, () => 1)).toBe(RETRY_BASE_MS);
    expect(retryDelayMs(2, () => 1)).toBe(4 * RETRY_BASE_MS);
    expect(retryDelayMs(3, () => 0.5)).toBe(0.75 * 16 * RETRY_BASE_MS);
  });

  it("is capped", () => {
    expect(retryDelayMs(20, () => 1)).toBe(RETRY_MAX_MS);
    expect(retryDelayMs(20, () => 0)).toBe(RETRY_MAX_MS / 2);
  });
});

describe("runFeedbackJobs", () => {
  it("evaluates queued jobs and marks them succeeded", async () => {
    const session = await queuedSession();
    const { evaluator, inputs } = fixedEvaluator(4);

    const summary = await run(session.id, evaluator, { now: at(1_000) });

    expect(summary).toEqual({ claimed: 3, succeeded: 3, retried: 0, dead: 0 });
    expect(inputs.map((input) => input.rubric.category).sort()).toEqual([
      "BEHAVIORAL",
      "CODING",
      "SYSTEM_DESIGN",
    ]);
    for (const answerId of session.answerIds) {
      expect(await job(answerId)).toMatchObject({
        status: "SUCCEEDED",
        attempts: 1,
        lockedBy: null,
        lockedUntil: null,
        lastError: null,
        finishedAt: at(1_000),
      });
    }
    const feedback = await getSessionFeedback(db.prisma, userId, session.id);
    expect([...feedback.values()].map((view) => view.overallScore)).toEqual([4, 4, 4]);

    // Nothing is due any more.
    expect(await run(session.id, evaluator)).toEqual({
      claimed: 0,
      succeeded: 0,
      retried: 0,
      dead: 0,
    });
  });

  it("picks the evaluator for the answer's owner", async () => {
    const expires = new Date(Date.now() + 3_600_000);
    const demo = await db.prisma.user.create({
      data: { email: "demo-worker@lattice.invalid", demoExpiresAt: expires },
    });
    const session = await createSession(db.prisma, {
      owner: demo.id,
      answers: [DEFAULT_ANSWERS[0]!],
    });
    await enqueueSessionFeedback(db.prisma, demo.id, session.id, { now: T0 });
    const evaluatorFor = vi.fn(() => fixedEvaluator().evaluator);

    await runFeedbackJobs(db.prisma, { sessionId: session.id, evaluatorFor, clock: () => T0 });

    expect(evaluatorFor).toHaveBeenCalledWith({ demoExpiresAt: expires });
  });

  it("retries a failed job after a backoff, keeping the answers that succeeded", async () => {
    const session = await queuedSession();
    const flaky: AnswerEvaluator = {
      id: "fake:model-1",
      evaluate: vi.fn(async (input: EvaluationInput) => {
        if (input.rubric.category === "BEHAVIORAL")
          throw new EvaluationError("HTTP 503", "provider_error");
        return evaluationFor(input.question.category, 3);
      }),
    };

    expect(await run(session.id, flaky)).toEqual({ claimed: 3, succeeded: 2, retried: 1, dead: 0 });
    const retry = RETRY_BASE_MS / 2; // random() = 0
    expect(await job(session.answerIds[1]!)).toMatchObject({
      status: "QUEUED",
      attempts: 1,
      runAt: at(retry),
      lockedBy: null,
      lastError: "EvaluationError: HTTP 503",
      finishedAt: null,
    });
    expect(console.error).toHaveBeenCalledOnce();

    // Not due before the backoff has elapsed.
    const { evaluator, inputs } = fixedEvaluator(5);
    expect((await run(session.id, evaluator, { now: at(retry - 1) })).claimed).toBe(0);

    expect(await run(session.id, evaluator, { now: at(retry) })).toMatchObject({
      claimed: 1,
      succeeded: 1,
    });
    expect(inputs.map((input) => input.rubric.category)).toEqual(["BEHAVIORAL"]);
    expect(await job(session.answerIds[1]!)).toMatchObject({ status: "SUCCEEDED", attempts: 2 });
    expect((await getSessionFeedback(db.prisma, userId, session.id)).size).toBe(3);
  });

  it(`dead-letters a job after ${MAX_ATTEMPTS} failed attempts`, async () => {
    const session = await queuedSession([DEFAULT_ANSWERS[0]!]);
    const answerId = session.answerIds[0]!;
    const evaluator = failing();

    let now = T0;
    const outcomes = [];
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      outcomes.push(await run(session.id, evaluator, { now }));
      now = (await job(answerId)).runAt;
    }

    expect(outcomes.map((summary) => [summary.retried, summary.dead])).toEqual([
      [1, 0],
      [1, 0],
      [1, 0],
      [0, 1],
    ]);
    expect(evaluator.evaluate).toHaveBeenCalledTimes(MAX_ATTEMPTS);
    expect(await job(answerId)).toMatchObject({
      status: "DEAD",
      attempts: MAX_ATTEMPTS,
      lastError: "EvaluationError: HTTP 503 from provider",
      lockedBy: null,
    });
    // Dead jobs are never picked up again on their own.
    expect((await run(session.id, evaluator, { now: at(24 * 3_600_000) })).claimed).toBe(0);
    expect(await db.prisma.feedback.count({ where: { answerId } })).toBe(0);
  });

  it("replaces feedback for a regenerate job, and keeps it if regenerating fails", async () => {
    const session = await queuedSession([DEFAULT_ANSWERS[0]!]);
    await run(session.id, fixedEvaluator(2).evaluator);

    await enqueueSessionFeedback(db.prisma, userId, session.id, { now: at(1), regenerate: true });
    await run(session.id, fixedEvaluator(5).evaluator, { now: at(1) });
    const score = async () =>
      (await getSessionFeedback(db.prisma, userId, session.id)).get(session.answerIds[0]!)!
        .overallScore;
    expect(await score()).toBe(5);

    await enqueueSessionFeedback(db.prisma, userId, session.id, { now: at(2), regenerate: true });
    expect((await run(session.id, failing("invalid_output"), { now: at(2) })).retried).toBe(1);
    expect(await score()).toBe(5);
  });

  it("does not take a job whose worker still holds it", async () => {
    const session = await queuedSession([DEFAULT_ANSWERS[0]!]);
    const answerId = session.answerIds[0]!;
    await db.prisma.feedbackJob.update({
      where: { answerId },
      data: { status: "RUNNING", attempts: 1, lockedBy: "other", lockedUntil: at(JOB_LOCK_MS) },
    });
    const { evaluator } = fixedEvaluator();

    expect((await run(session.id, evaluator, { now: at(JOB_LOCK_MS - 1) })).claimed).toBe(0);
    expect(evaluator.evaluate).not.toHaveBeenCalled();
  });

  it("takes over a job whose worker died, counting the attempt", async () => {
    const session = await queuedSession([DEFAULT_ANSWERS[0]!]);
    const answerId = session.answerIds[0]!;
    await db.prisma.feedbackJob.update({
      where: { answerId },
      data: { status: "RUNNING", attempts: 1, lockedBy: "crashed", lockedUntil: at(JOB_LOCK_MS) },
    });

    const summary = await run(session.id, fixedEvaluator().evaluator, { now: at(JOB_LOCK_MS) });

    expect(summary).toMatchObject({ claimed: 1, succeeded: 1 });
    expect(await job(answerId)).toMatchObject({ status: "SUCCEEDED", attempts: 2 });
  });

  it("dead-letters a job whose worker died on its last attempt", async () => {
    const session = await queuedSession([DEFAULT_ANSWERS[0]!]);
    const answerId = session.answerIds[0]!;
    await db.prisma.feedbackJob.update({
      where: { answerId },
      data: {
        status: "RUNNING",
        attempts: MAX_ATTEMPTS,
        lockedBy: "crashed",
        lockedUntil: at(JOB_LOCK_MS),
      },
    });
    const { evaluator } = fixedEvaluator();

    expect(await run(session.id, evaluator, { now: at(JOB_LOCK_MS) })).toEqual({
      claimed: 0,
      succeeded: 0,
      retried: 0,
      dead: 1,
    });
    expect(evaluator.evaluate).not.toHaveBeenCalled();
    expect(await job(answerId)).toMatchObject({
      status: "DEAD",
      lockedBy: null,
      finishedAt: at(JOB_LOCK_MS),
      lastError: "Worker stopped before the last attempt finished",
    });
  });

  it("drops a late result once another worker has taken the job over", async () => {
    const session = await queuedSession([DEFAULT_ANSWERS[0]!]);
    const answerId = session.answerIds[0]!;
    const slow = blockingEvaluator(3);

    const pending = run(session.id, slow.evaluator);
    await slow.running;
    // The claim lapsed and another worker took the job (and is still on it).
    await db.prisma.feedbackJob.update({
      where: { answerId },
      data: { lockedBy: "successor", attempts: 2 },
    });
    slow.release();

    expect(await pending).toEqual({ claimed: 1, succeeded: 0, retried: 0, dead: 0 });
    expect(await job(answerId)).toMatchObject({
      status: "RUNNING",
      lockedBy: "successor",
      attempts: 2,
    });
    expect(console.warn).toHaveBeenCalledWith(expect.stringMatching(/taken over/));
  });

  it("evaluates each job once when workers run concurrently", async () => {
    const session = await queuedSession();
    const evaluate = vi.fn(async (input: EvaluationInput) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return evaluationFor(input.question.category, 3);
    });
    const evaluator: AnswerEvaluator = { id: "fake:model-1", evaluate };

    const summaries = await Promise.all([
      run(session.id, evaluator, { concurrency: 1 }),
      run(session.id, evaluator, { concurrency: 1 }),
      run(session.id, evaluator, { concurrency: 3 }),
    ]);

    expect(evaluate).toHaveBeenCalledTimes(3);
    expect(summaries.reduce((sum, summary) => sum + summary.succeeded, 0)).toBe(3);
    expect(await db.prisma.feedback.count({ where: { answerId: { in: session.answerIds } } })).toBe(
      3,
    );
  });

  it("runs only the given session's jobs when scoped", async () => {
    const mine = await queuedSession([DEFAULT_ANSWERS[0]!]);
    const other = await queuedSession([DEFAULT_ANSWERS[1]!]);

    await run(mine.id, fixedEvaluator().evaluator);

    expect((await job(mine.answerIds[0]!)).status).toBe("SUCCEEDED");
    expect((await job(other.answerIds[0]!)).status).toBe("QUEUED");
  });

  it("sweeps every session's jobs when unscoped, oldest due first, up to maxJobs", async () => {
    await db.prisma.feedbackJob.deleteMany({ where: { status: { in: ["QUEUED", "RUNNING"] } } });
    const a = await queuedSession([DEFAULT_ANSWERS[0]!]);
    const b = await queuedSession([DEFAULT_ANSWERS[1]!]);
    await db.prisma.feedbackJob.update({
      where: { answerId: b.answerIds[0]! },
      data: { runAt: at(-60_000) },
    });

    const summary = await runFeedbackJobs(db.prisma, {
      evaluatorFor: () => fixedEvaluator().evaluator,
      clock: () => T0,
      maxJobs: 1,
    });

    expect(summary.claimed).toBe(1);
    expect((await job(b.answerIds[0]!)).status).toBe("SUCCEEDED");
    expect((await job(a.answerIds[0]!)).status).toBe("QUEUED");
  });

  it("stops claiming once its time budget is spent", async () => {
    const session = await queuedSession();
    let now = T0.getTime();
    const clock = () => new Date((now += 10_000));

    const summary = await runFeedbackJobs(db.prisma, {
      sessionId: session.id,
      evaluatorFor: () => fixedEvaluator().evaluator,
      clock,
      concurrency: 1,
      timeBudgetMs: 25_000,
    });

    expect(summary.claimed).toBeLessThan(3);
    expect(summary.claimed).toBeGreaterThan(0);
  });
});

describe("observability", () => {
  it("runs each job in a feedback.job span with its outcome, parenting the evaluation", async () => {
    tracing.reset();
    const session = await queuedSession([DEFAULT_ANSWERS[0]!]);
    await run(session.id, fixedEvaluator(4).evaluator, { now: at(1_000) });

    const [jobSpan] = tracing.spansNamed("feedback.job");
    expect(jobSpan!.attributes).toMatchObject({
      "lattice.job.attempt": 1,
      "lattice.job.regenerate": false,
      "lattice.job.outcome": "succeeded",
    });
    const [evaluation] = tracing.spansNamed("feedback.evaluate");
    expect(parentSpanId(evaluation!)).toBe(jobSpan!.spanContext().spanId);
  });

  it("logs a failed attempt with the job, answer and attempt number but not the answer text", async () => {
    const session = await queuedSession([DEFAULT_ANSWERS[0]!]);
    vi.mocked(console.error).mockClear();

    await run(session.id, failing(), { now: at(1_000) });

    expect(console.error).toHaveBeenCalledOnce();
    const line = String(vi.mocked(console.error).mock.calls[0]![0]);
    expect(JSON.parse(line)).toMatchObject({
      level: "error",
      component: "feedback.worker",
      message: "Feedback job attempt failed; will retry",
      attempt: 1,
      maxAttempts: MAX_ATTEMPTS,
      error: { name: "EvaluationError" },
    });
    expect(line).not.toContain(DEFAULT_ANSWERS[0]!.content);
  });

  it("marks the job span failed outcome=dead after the last attempt", async () => {
    tracing.reset();
    const session = await queuedSession([DEFAULT_ANSWERS[0]!]);
    await run(session.id, failing(), { now: at(1_000) });
    await db.prisma.feedbackJob.updateMany({
      where: { answer: { sessionId: session.id } },
      data: { attempts: MAX_ATTEMPTS - 1, runAt: T0 },
    });
    tracing.reset();

    await run(session.id, failing(), { now: at(2_000) });

    expect(tracing.spansNamed("feedback.job")[0]!.attributes["lattice.job.outcome"]).toBe("dead");
    expect(console.error).toHaveBeenLastCalledWith(
      expect.stringContaining("Feedback job dead-lettered"),
    );
  });
});
