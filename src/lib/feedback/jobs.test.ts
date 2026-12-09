// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { PrismaClient } from "@/generated/prisma/client";
import { seedQuestionBank } from "@/lib/seed/seed";
import { createTestDatabase, type TestDatabase } from "@/test/db";
import { createSession, DEFAULT_ANSWERS } from "@/test/sessions";

import { enqueueSessionFeedback, getFeedbackProgress } from "./jobs";
import type { BucketPolicy } from "./token-bucket";

let db: TestDatabase;
let userId: string;
let otherUserId: string;

beforeAll(async () => {
  db = await createTestDatabase();
  await seedQuestionBank(db.prisma);
  userId = (await db.prisma.user.create({ data: { email: "ada@example.com" } })).id;
  otherUserId = (await db.prisma.user.create({ data: { email: "eve@example.com" } })).id;
});

afterAll(async () => {
  await db.dispose();
});

const T0 = new Date("2026-12-09T09:00:00.000Z");
const seconds = (n: number) => new Date(T0.getTime() + n * 1_000);

let emails = 0;
async function newUser(): Promise<string> {
  emails += 1;
  return (await db.prisma.user.create({ data: { email: `jobs-${emails}@example.com` } })).id;
}

const jobsFor = (answerIds: string[]) =>
  db.prisma.feedbackJob.findMany({
    where: { answerId: { in: answerIds } },
    orderBy: { answer: { position: "asc" } },
  });

async function storeFeedback(answerId: string, overallScore = 3) {
  await db.prisma.feedback.create({
    data: { answerId, overallScore, summary: "Earlier feedback.", evaluator: "fake:model-1" },
  });
}

describe("enqueueSessionFeedback", () => {
  it("queues one job per answer, due immediately", async () => {
    const session = await createSession(db.prisma, { owner: userId });

    const result = await enqueueSessionFeedback(db.prisma, userId, session.id, { now: T0 });

    expect(result).toEqual({
      ok: true,
      value: session.answerIds.map((answerId) => ({ answerId, status: "queued" })),
    });
    const jobs = await jobsFor(session.answerIds);
    expect(jobs).toHaveLength(3);
    for (const job of jobs) {
      expect(job).toMatchObject({
        status: "QUEUED",
        regenerate: false,
        attempts: 0,
        runAt: T0,
        enqueuedAt: T0,
        lockedBy: null,
        finishedAt: null,
      });
    }
  });

  it("skips answers that have feedback, unless regenerating", async () => {
    const session = await createSession(db.prisma, { owner: userId });
    await storeFeedback(session.answerIds[0]!);

    const first = await enqueueSessionFeedback(db.prisma, userId, session.id, { now: T0 });
    expect(first.ok && first.value.map((outcome) => outcome.status)).toEqual([
      "skipped",
      "queued",
      "queued",
    ]);
    expect(await jobsFor(session.answerIds)).toHaveLength(2);

    // Pretend the worker finished the two jobs, then regenerate everything.
    await db.prisma.feedbackJob.updateMany({
      where: { answerId: { in: session.answerIds } },
      data: { status: "SUCCEEDED", attempts: 1, finishedAt: seconds(5) },
    });
    const again = await enqueueSessionFeedback(db.prisma, userId, session.id, {
      now: seconds(10),
      regenerate: true,
    });
    expect(again.ok && again.value.every((outcome) => outcome.status === "queued")).toBe(true);
    const jobs = await jobsFor(session.answerIds);
    expect(jobs.map((job) => [job.status, job.regenerate, job.attempts])).toEqual([
      ["QUEUED", true, 0],
      ["QUEUED", true, 0],
      ["QUEUED", true, 0],
    ]);
    expect(
      jobs.every((job) => job.finishedAt === null && job.runAt.getTime() === seconds(10).getTime()),
    ).toBe(true);
  });

  it("leaves active jobs alone and reports them as in progress", async () => {
    const session = await createSession(db.prisma, { owner: userId });
    await enqueueSessionFeedback(db.prisma, userId, session.id, { now: T0 });
    await db.prisma.feedbackJob.update({
      where: { answerId: session.answerIds[0]! },
      data: { status: "RUNNING", attempts: 1, lockedBy: "worker-1", lockedUntil: seconds(120) },
    });

    const result = await enqueueSessionFeedback(db.prisma, userId, session.id, {
      now: seconds(1),
      regenerate: true,
    });

    expect(result.ok && result.value.every((outcome) => outcome.status === "in_progress")).toBe(
      true,
    );
    const jobs = await jobsFor(session.answerIds);
    expect(jobs[0]).toMatchObject({ status: "RUNNING", lockedBy: "worker-1", regenerate: false });
    expect(jobs[1]).toMatchObject({ status: "QUEUED", runAt: T0, regenerate: false });
  });

  it("starts a dead-lettered job over", async () => {
    const session = await createSession(db.prisma, {
      owner: userId,
      answers: [DEFAULT_ANSWERS[0]!],
    });
    const answerId = session.answerIds[0]!;
    await db.prisma.feedbackJob.create({
      data: {
        answerId,
        status: "DEAD",
        attempts: 4,
        runAt: T0,
        enqueuedAt: T0,
        finishedAt: seconds(300),
        lastError: "EvaluationError: HTTP 503",
      },
    });

    const result = await enqueueSessionFeedback(db.prisma, userId, session.id, {
      now: seconds(600),
    });

    expect(result).toEqual({ ok: true, value: [{ answerId, status: "queued" }] });
    expect(await db.prisma.feedbackJob.findUniqueOrThrow({ where: { answerId } })).toMatchObject({
      status: "QUEUED",
      attempts: 0,
      runAt: seconds(600),
      enqueuedAt: seconds(600),
      lastError: null,
      finishedAt: null,
    });
  });

  it("refuses sessions in progress, and treats foreign or missing ones as not found", async () => {
    const live = await createSession(db.prisma, { owner: userId, inProgress: true });
    await expect(enqueueSessionFeedback(db.prisma, userId, live.id)).resolves.toEqual({
      ok: false,
      error: "not_submitted",
    });

    const mine = await createSession(db.prisma, { owner: userId });
    await expect(enqueueSessionFeedback(db.prisma, otherUserId, mine.id)).resolves.toEqual({
      ok: false,
      error: "not_found",
    });
    await expect(enqueueSessionFeedback(db.prisma, userId, "missing-session")).resolves.toEqual({
      ok: false,
      error: "not_found",
    });
    expect(await jobsFor([...live.answerIds, ...mine.answerIds])).toHaveLength(0);
  });

  it("finalizes an expired session first, then queues it", async () => {
    const session = await createSession(db.prisma, {
      owner: userId,
      inProgress: true,
      answers: [DEFAULT_ANSWERS[0]!],
    });
    const later = new Date(Date.now() + 2 * 3_600_000);
    const result = await enqueueSessionFeedback(db.prisma, userId, session.id, { now: later });
    expect(result.ok).toBe(true);
    const row = await db.prisma.practiceSession.findUniqueOrThrow({ where: { id: session.id } });
    expect(row.status).toBe("SUBMITTED");
  });

  it("goes away with its answer", async () => {
    const owner = await newUser();
    const session = await createSession(db.prisma, { owner });
    await enqueueSessionFeedback(db.prisma, owner, session.id, { now: T0 });
    await db.prisma.user.delete({ where: { id: owner } });
    expect(await jobsFor(session.answerIds)).toHaveLength(0);
  });
});

describe("enqueueSessionFeedback with a budget", () => {
  // Three tokens, regaining one an hour: one full session, then a long wait.
  const POLICY: BucketPolicy = { capacity: 3, refillPerHour: 1 };
  const tokens = async (owner: string) =>
    (await db.prisma.feedbackBudget.findUnique({ where: { userId: owner } }))?.tokens;

  it("charges one token per answer that needs the model; empty answers are free", async () => {
    const owner = await newUser();
    const session = await createSession(db.prisma, {
      owner,
      answers: [DEFAULT_ANSWERS[0]!, { question: "two-sum", content: "  " }],
    });

    const result = await enqueueSessionFeedback(db.prisma, owner, session.id, {
      budget: POLICY,
      now: T0,
    });

    expect(result.ok && result.value.map((outcome) => outcome.status)).toEqual([
      "queued",
      "queued",
    ]);
    expect(await tokens(owner)).toBe(2);
  });

  it("refuses the whole request when the budget is short, and queues nothing", async () => {
    const owner = await newUser();
    const first = await createSession(db.prisma, { owner });
    await enqueueSessionFeedback(db.prisma, owner, first.id, { budget: POLICY, now: T0 });

    const second = await createSession(db.prisma, { owner });
    const result = await enqueueSessionFeedback(db.prisma, owner, second.id, {
      budget: POLICY,
      now: T0,
    });

    // Three answers need three tokens; at one an hour that is three hours away.
    expect(result).toEqual({
      ok: false,
      error: "rate_limited",
      retryAt: new Date(T0.getTime() + 3 * 3_600_000),
    });
    expect(await jobsFor(second.answerIds)).toHaveLength(0);
  });

  it("does not charge for answers that are skipped or already in progress", async () => {
    const owner = await newUser();
    const session = await createSession(db.prisma, { owner });
    await enqueueSessionFeedback(db.prisma, owner, session.id, { budget: POLICY, now: T0 });
    expect(await tokens(owner)).toBe(0);

    // The bucket is empty, but nothing new needs evaluating, so it is not refused.
    const again = await enqueueSessionFeedback(db.prisma, owner, session.id, {
      budget: POLICY,
      now: T0,
    });
    expect(again.ok && again.value.every((outcome) => outcome.status === "in_progress")).toBe(true);

    // Once finished, a plain retry skips them; regenerating calls the model, so it is metered.
    await db.prisma.feedbackJob.updateMany({
      where: { answerId: { in: session.answerIds } },
      data: { status: "SUCCEEDED" },
    });
    for (const answerId of session.answerIds) await storeFeedback(answerId);
    const skipped = await enqueueSessionFeedback(db.prisma, owner, session.id, {
      budget: POLICY,
      now: T0,
    });
    expect(skipped.ok && skipped.value.every((outcome) => outcome.status === "skipped")).toBe(true);
    await expect(
      enqueueSessionFeedback(db.prisma, owner, session.id, {
        budget: POLICY,
        now: T0,
        regenerate: true,
      }),
    ).resolves.toMatchObject({ ok: false, error: "rate_limited" });
  });

  it("gives the token back when a racing request queued the answer first", async () => {
    const owner = await newUser();
    const session = await createSession(db.prisma, { owner, answers: [DEFAULT_ANSWERS[0]!] });
    const answerId = session.answerIds[0]!;
    // The racer's job, created after this request looked for active jobs but before it
    // enqueued: simulated by hiding active jobs from that first look.
    await db.prisma.feedbackJob.create({ data: { answerId, runAt: T0, enqueuedAt: T0 } });
    const staleRead = new Proxy(db.prisma, {
      get(target, property, receiver) {
        if (property !== "feedbackJob") return Reflect.get(target, property, receiver);
        return { ...target.feedbackJob, findMany: async () => [] };
      },
    }) as PrismaClient;

    const result = await enqueueSessionFeedback(staleRead, owner, session.id, {
      budget: POLICY,
      now: T0,
    });

    expect(result).toEqual({ ok: true, value: [{ answerId, status: "in_progress" }] });
    expect(await tokens(owner)).toBe(POLICY.capacity);
    expect(await db.prisma.feedbackJob.count({ where: { answerId } })).toBe(1);
  });

  it("queues each answer once when two requests race", async () => {
    const owner = await newUser();
    const session = await createSession(db.prisma, { owner });

    const results = await Promise.all([
      enqueueSessionFeedback(db.prisma, owner, session.id, { budget: POLICY, now: T0 }),
      enqueueSessionFeedback(db.prisma, owner, session.id, { budget: POLICY, now: T0 }),
    ]);

    const queued = results.flatMap((result) =>
      result.ok ? result.value.filter((outcome) => outcome.status === "queued") : [],
    );
    expect(queued.map((outcome) => outcome.answerId).sort()).toEqual([...session.answerIds].sort());
    expect(await jobsFor(session.answerIds)).toHaveLength(3);
    // Whichever way the race went, exactly one session's worth of tokens is spent.
    expect(await tokens(owner)).toBe(0);
  });
});

describe("getFeedbackProgress", () => {
  it("reports each answer's state in question order, and counts what is pending", async () => {
    const session = await createSession(db.prisma, {
      owner: userId,
      answers: [
        ...DEFAULT_ANSWERS,
        { question: "lru-cache", content: "Hash map plus doubly linked list." },
      ],
    });
    const [none, queued, retrying, failed] = session.answerIds as [string, string, string, string];
    const base = { runAt: T0, enqueuedAt: T0 };
    await db.prisma.feedbackJob.createMany({
      data: [
        { answerId: queued, ...base },
        { answerId: retrying, ...base, attempts: 2, runAt: seconds(60), lastError: "boom" },
        { answerId: failed, ...base, status: "DEAD", attempts: 4, finishedAt: seconds(90) },
      ],
    });

    const progress = await getFeedbackProgress(db.prisma, userId, session.id);

    expect(progress).toEqual({
      pending: 2,
      answers: [
        { answerId: none, state: "none", attempts: 0, nextAttemptAt: null },
        { answerId: queued, state: "queued", attempts: 0, nextAttemptAt: null },
        { answerId: retrying, state: "retrying", attempts: 2, nextAttemptAt: seconds(60) },
        { answerId: failed, state: "failed", attempts: 4, nextAttemptAt: null },
      ],
    });
  });

  it("tells done, running and regenerating answers apart", async () => {
    const session = await createSession(db.prisma, { owner: userId });
    const [done, running, regenerating] = session.answerIds as [string, string, string];
    for (const answerId of session.answerIds) await storeFeedback(answerId);
    const base = { runAt: T0, enqueuedAt: T0 };
    await db.prisma.feedbackJob.createMany({
      data: [
        { answerId: done, ...base, status: "SUCCEEDED", attempts: 1 },
        { answerId: running, ...base, status: "RUNNING", attempts: 1, lockedUntil: seconds(120) },
        { answerId: regenerating, ...base, regenerate: true },
      ],
    });

    const progress = await getFeedbackProgress(db.prisma, userId, session.id);
    expect(progress?.answers.map((answer) => answer.state)).toEqual(["done", "running", "queued"]);
    expect(progress?.pending).toBe(2);
  });

  it("is null for someone else's session or a missing one", async () => {
    const session = await createSession(db.prisma, { owner: userId });
    expect(await getFeedbackProgress(db.prisma, otherUserId, session.id)).toBeNull();
    expect(await getFeedbackProgress(db.prisma, userId, "missing-session")).toBeNull();
  });
});
