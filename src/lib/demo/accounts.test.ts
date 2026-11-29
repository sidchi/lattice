// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "@/test/db";

import {
  createPrismaDemoAccounts,
  DEMO_EMAIL_DOMAIN,
  DEMO_TTL_MS,
  DEMO_USER_NAME,
  DemoCapacityError,
  demoEmail,
  isDemoEmail,
  purgeExpiredDemoUsers,
} from "./accounts";

const NOW = new Date("2026-11-29T12:00:00.000Z");
const later = (ms: number) => new Date(NOW.getTime() + ms);

let db: TestDatabase;

beforeEach(async () => {
  db = await createTestDatabase();
});

afterEach(async () => {
  await db.dispose();
});

describe("demo emails", () => {
  it("are unique addresses on a reserved, undeliverable domain", () => {
    expect(demoEmail("abc")).toBe(`demo-abc@${DEMO_EMAIL_DOMAIN}`);
    expect(demoEmail()).not.toBe(demoEmail());
    expect(DEMO_EMAIL_DOMAIN.endsWith(".invalid")).toBe(true);
  });

  it("are recognized regardless of case, and real emails are not", () => {
    expect(isDemoEmail(demoEmail("abc").toUpperCase())).toBe(true);
    expect(isDemoEmail("ada@example.com")).toBe(false);
    expect(isDemoEmail(`ada@not-${DEMO_EMAIL_DOMAIN}`)).toBe(false);
  });
});

describe("createPrismaDemoAccounts", () => {
  it("creates a fresh demo user that expires after the TTL", async () => {
    const account = await createPrismaDemoAccounts(db.prisma).start(NOW);

    expect(account).toMatchObject({ name: DEMO_USER_NAME, expiresAt: later(DEMO_TTL_MS) });
    expect(isDemoEmail(account.email)).toBe(true);
    const row = await db.prisma.user.findUniqueOrThrow({ where: { id: account.id } });
    expect(row.demoExpiresAt).toEqual(later(DEMO_TTL_MS));
  });

  it("gives every visitor their own account", async () => {
    const demo = createPrismaDemoAccounts(db.prisma);
    const [a, b] = await Promise.all([demo.start(NOW), demo.start(NOW)]);
    expect(a.id).not.toBe(b.id);
    expect(await db.prisma.user.count()).toBe(2);
  });

  it("refuses new demos at capacity, counting only live demo accounts", async () => {
    await db.prisma.user.create({ data: { email: "ada@example.com" } });
    const demo = createPrismaDemoAccounts(db.prisma, { maxActive: 2 });
    await demo.start(NOW);
    await demo.start(NOW);

    await expect(demo.start(NOW)).rejects.toBeInstanceOf(DemoCapacityError);
    expect(await db.prisma.user.count()).toBe(3);
  });

  it("frees capacity by purging expired demos before counting", async () => {
    const demo = createPrismaDemoAccounts(db.prisma, { maxActive: 1, ttlMs: 1000 });
    const first = await demo.start(NOW);

    const second = await demo.start(later(1000));

    expect(await db.prisma.user.findUnique({ where: { id: first.id } })).toBeNull();
    expect(await db.prisma.user.findUnique({ where: { id: second.id } })).not.toBeNull();
  });
});

describe("purgeExpiredDemoUsers", () => {
  async function demoWithPractice(expiresAt: Date) {
    const question = await db.prisma.question.upsert({
      where: { slug: "q" },
      update: {},
      create: {
        slug: "q",
        title: "Question",
        prompt: "Explain something.",
        category: "BEHAVIORAL",
        difficulty: "EASY",
        timeLimitSec: 600,
      },
    });
    return db.prisma.user.create({
      data: {
        email: demoEmail(),
        demoExpiresAt: expiresAt,
        practiceSessions: {
          create: {
            timeLimitSec: 600,
            answers: { create: { questionId: question.id, position: 0, content: "An answer." } },
          },
        },
      },
    });
  }

  it("deletes expired demo users and everything they own, and nobody else", async () => {
    const real = await db.prisma.user.create({ data: { email: "ada@example.com" } });
    const expired = await demoWithPractice(NOW);
    const live = await demoWithPractice(later(1));

    expect(await purgeExpiredDemoUsers(db.prisma, NOW)).toBe(1);

    const remaining = await db.prisma.user.findMany({ select: { id: true } });
    expect(remaining.map((user) => user.id).sort()).toEqual([real.id, live.id].sort());
    expect(await db.prisma.practiceSession.count({ where: { userId: expired.id } })).toBe(0);
    expect(await db.prisma.answer.count()).toBe(1);
    expect(await db.prisma.question.count()).toBe(1);
  });

  it("is a no-op when nothing has expired", async () => {
    await demoWithPractice(later(1));
    expect(await purgeExpiredDemoUsers(db.prisma, NOW)).toBe(0);
  });
});
