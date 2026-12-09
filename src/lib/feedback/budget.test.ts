// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { PrismaClient } from "@/generated/prisma/client";
import { createTestDatabase, type TestDatabase } from "@/test/db";

import { consumeFeedbackBudget, MAX_BUDGET_ATTEMPTS, refundFeedbackBudget } from "./budget";
import type { BucketPolicy } from "./token-bucket";

let db: TestDatabase;

beforeAll(async () => {
  db = await createTestDatabase();
});

afterAll(async () => {
  await db.dispose();
});

const POLICY: BucketPolicy = { capacity: 3, refillPerHour: 12 }; // one token every 5 minutes
const T0 = new Date("2026-12-06T12:00:00.000Z");
const minutes = (n: number) => new Date(T0.getTime() + n * 60_000);

let emails = 0;
async function newUser(): Promise<string> {
  emails += 1;
  return (await db.prisma.user.create({ data: { email: `budget-${emails}@example.com` } })).id;
}

describe("consumeFeedbackBudget", () => {
  it("starts a new user with a full bucket and stores the remainder", async () => {
    const userId = await newUser();
    expect(await consumeFeedbackBudget(db.prisma, userId, 2, POLICY, { now: T0 })).toEqual({
      ok: true,
    });
    const row = await db.prisma.feedbackBudget.findUniqueOrThrow({ where: { userId } });
    expect(row).toMatchObject({ tokens: 1, refilledAt: T0, version: 0 });
  });

  it("refuses once the bucket is empty, says when to retry, and charges nothing", async () => {
    const userId = await newUser();
    await consumeFeedbackBudget(db.prisma, userId, 3, POLICY, { now: T0 });

    const refused = await consumeFeedbackBudget(db.prisma, userId, 2, POLICY, { now: minutes(1) });
    // 0.2 tokens accrued after a minute; 1.8 more at 12/hour is 9 more minutes.
    expect(refused).toEqual({ ok: false, available: 0, retryAt: minutes(10) });

    const row = await db.prisma.feedbackBudget.findUniqueOrThrow({ where: { userId } });
    expect(row).toMatchObject({ tokens: 0, refilledAt: T0, version: 0 });

    expect(await consumeFeedbackBudget(db.prisma, userId, 2, POLICY, { now: minutes(10) })).toEqual(
      { ok: true },
    );
  });

  it("does not write anything for a zero-cost request", async () => {
    const userId = await newUser();
    expect(await consumeFeedbackBudget(db.prisma, userId, 0, POLICY, { now: T0 })).toEqual({
      ok: true,
    });
    expect(await db.prisma.feedbackBudget.count({ where: { userId } })).toBe(0);
  });

  it("bumps the version on every successful update", async () => {
    const userId = await newUser();
    for (let i = 0; i < 3; i++) {
      await consumeFeedbackBudget(db.prisma, userId, 1, POLICY, { now: minutes(i) });
    }
    const row = await db.prisma.feedbackBudget.findUniqueOrThrow({ where: { userId } });
    expect(row.version).toBe(2);
  });

  it("never over-spends under concurrent requests", async () => {
    const userId = await newUser();
    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        consumeFeedbackBudget(db.prisma, userId, 1, POLICY, { now: T0 }),
      ),
    );
    // With every attempt at the same instant, exactly `capacity` requests can win. Losers
    // either saw an empty bucket or ran out of optimistic retries; both are refusals.
    expect(results.filter((result) => result.ok)).toHaveLength(POLICY.capacity);
    const row = await db.prisma.feedbackBudget.findUniqueOrThrow({ where: { userId } });
    expect(row.tokens).toBe(0);
  });

  it("fails closed with a short retry when it keeps losing the race", async () => {
    const userId = await newUser();
    await consumeFeedbackBudget(db.prisma, userId, 1, POLICY, { now: T0 });

    // Simulate a writer that always gets in between our read and our conditional update.
    const updateMany = vi.fn(async () => ({ count: 0 }));
    const contended = {
      feedbackBudget: {
        findUnique: (args: Parameters<typeof db.prisma.feedbackBudget.findUnique>[0]) =>
          db.prisma.feedbackBudget.findUnique(args),
        updateMany,
      },
    } as unknown as PrismaClient;

    const result = await consumeFeedbackBudget(contended, userId, 1, POLICY, { now: T0 });
    expect(result).toEqual({ ok: false, available: 0, retryAt: new Date(T0.getTime() + 1_000) });
    expect(updateMany).toHaveBeenCalledTimes(MAX_BUDGET_ATTEMPTS);
  });

  it("is removed with its user", async () => {
    const userId = await newUser();
    await consumeFeedbackBudget(db.prisma, userId, 1, POLICY, { now: T0 });
    await db.prisma.user.delete({ where: { id: userId } });
    expect(await db.prisma.feedbackBudget.count({ where: { userId } })).toBe(0);
  });
});

describe("refundFeedbackBudget", () => {
  it("gives tokens back, capped at capacity, and bumps the version", async () => {
    const userId = await newUser();
    await consumeFeedbackBudget(db.prisma, userId, 3, POLICY, { now: T0 });

    expect(await refundFeedbackBudget(db.prisma, userId, 2, POLICY, { now: T0 })).toBe(true);
    expect(await db.prisma.feedbackBudget.findUniqueOrThrow({ where: { userId } })).toMatchObject({
      tokens: 2,
      refilledAt: T0,
      version: 1,
    });

    await refundFeedbackBudget(db.prisma, userId, 3, POLICY, { now: T0 });
    const row = await db.prisma.feedbackBudget.findUniqueOrThrow({ where: { userId } });
    expect(row.tokens).toBe(POLICY.capacity);
  });

  it("does nothing for a user who was never charged", async () => {
    const userId = await newUser();
    expect(await refundFeedbackBudget(db.prisma, userId, 1, POLICY, { now: T0 })).toBe(true);
    expect(await db.prisma.feedbackBudget.count({ where: { userId } })).toBe(0);
  });

  it("gives up after losing every race, leaving the balance untouched", async () => {
    const userId = await newUser();
    await consumeFeedbackBudget(db.prisma, userId, 2, POLICY, { now: T0 });
    const updateMany = vi.fn(async () => ({ count: 0 }));
    const contended = {
      feedbackBudget: {
        findUnique: (args: Parameters<typeof db.prisma.feedbackBudget.findUnique>[0]) =>
          db.prisma.feedbackBudget.findUnique(args),
        updateMany,
      },
    } as unknown as PrismaClient;

    expect(await refundFeedbackBudget(contended, userId, 1, POLICY, { now: T0 })).toBe(false);
    expect(updateMany).toHaveBeenCalledTimes(MAX_BUDGET_ATTEMPTS);
    const row = await db.prisma.feedbackBudget.findUniqueOrThrow({ where: { userId } });
    expect(row.tokens).toBe(1);
  });
});
