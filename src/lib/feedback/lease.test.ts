// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "@/test/db";

import { acquireLease, LEASE_TTL_MS, releaseLease } from "./lease";

let db: TestDatabase;
let questionId: string;
let userId: string;

beforeAll(async () => {
  db = await createTestDatabase();
  userId = (await db.prisma.user.create({ data: { email: "lease@example.com" } })).id;
  questionId = (
    await db.prisma.question.create({
      data: {
        slug: "lease-question",
        title: "Lease question",
        prompt: "Sample prompt.",
        category: "CODING",
        difficulty: "EASY",
        timeLimitSec: 600,
      },
    })
  ).id;
});

afterAll(async () => {
  await db.dispose();
});

const T0 = new Date("2026-12-06T12:00:00.000Z");
const later = (ms: number) => new Date(T0.getTime() + ms);

async function newAnswer(): Promise<string> {
  const session = await db.prisma.practiceSession.create({
    data: {
      userId,
      timeLimitSec: 600,
      status: "SUBMITTED",
      answers: { create: [{ questionId, position: 0, content: "Sample answer." }] },
    },
    include: { answers: true },
  });
  return session.answers[0]!.id;
}

describe("acquireLease", () => {
  it("grants a free answer and records the holder and expiry", async () => {
    const answerId = await newAnswer();
    expect(await acquireLease(db.prisma, answerId, "req-a", { now: T0 })).toBe(true);
    const lease = await db.prisma.feedbackLease.findUniqueOrThrow({ where: { answerId } });
    expect(lease).toMatchObject({ holder: "req-a", expiresAt: later(LEASE_TTL_MS) });
  });

  it("refuses a second holder while the lease is live, even the same holder twice", async () => {
    const answerId = await newAnswer();
    await acquireLease(db.prisma, answerId, "req-a", { now: T0 });
    expect(await acquireLease(db.prisma, answerId, "req-b", { now: later(1_000) })).toBe(false);
    expect(await acquireLease(db.prisma, answerId, "req-a", { now: later(1_000) })).toBe(false);
  });

  it("lets exactly one of many concurrent requests win", async () => {
    const answerId = await newAnswer();
    const wins = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        acquireLease(db.prisma, answerId, `req-${i}`, { now: T0 }),
      ),
    );
    expect(wins.filter(Boolean)).toHaveLength(1);
  });

  it("takes over an expired lease, once", async () => {
    const answerId = await newAnswer();
    await acquireLease(db.prisma, answerId, "crashed", { now: T0, ttlMs: 1_000 });

    const takeovers = await Promise.all([
      acquireLease(db.prisma, answerId, "req-b", { now: later(5_000) }),
      acquireLease(db.prisma, answerId, "req-c", { now: later(5_000) }),
    ]);
    expect(takeovers.filter(Boolean)).toHaveLength(1);
    const lease = await db.prisma.feedbackLease.findUniqueOrThrow({ where: { answerId } });
    expect(["req-b", "req-c"]).toContain(lease.holder);
  });
});

describe("releaseLease", () => {
  it("frees the answer for the next request", async () => {
    const answerId = await newAnswer();
    await acquireLease(db.prisma, answerId, "req-a", { now: T0 });
    await releaseLease(db.prisma, answerId, "req-a");
    expect(await acquireLease(db.prisma, answerId, "req-b", { now: T0 })).toBe(true);
  });

  it("cannot release a lease that another request has since taken over", async () => {
    const answerId = await newAnswer();
    await acquireLease(db.prisma, answerId, "slow", { now: T0, ttlMs: 1_000 });
    await acquireLease(db.prisma, answerId, "fresh", { now: later(5_000) });

    await releaseLease(db.prisma, answerId, "slow");
    const lease = await db.prisma.feedbackLease.findUniqueOrThrow({ where: { answerId } });
    expect(lease.holder).toBe("fresh");
    await releaseLease(db.prisma, answerId, "fresh");
    await releaseLease(db.prisma, answerId, "fresh"); // idempotent
    expect(await db.prisma.feedbackLease.count({ where: { answerId } })).toBe(0);
  });

  it("goes away with its answer", async () => {
    const answerId = await newAnswer();
    await acquireLease(db.prisma, answerId, "req-a", { now: T0 });
    await db.prisma.answer.delete({ where: { id: answerId } });
    expect(await db.prisma.feedbackLease.count({ where: { answerId } })).toBe(0);
  });
});
