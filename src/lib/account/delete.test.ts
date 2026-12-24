// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { seedQuestionBank } from "@/lib/seed/seed";
import { createPopulatedUser, ownedRowCounts } from "@/test/account";
import { createTestDatabase, type TestDatabase } from "@/test/db";

import { deleteAccount } from "./delete";

let db: TestDatabase;

beforeEach(async () => {
  db = await createTestDatabase();
  await seedQuestionBank(db.prisma);
});

afterEach(async () => {
  await db.dispose();
});

describe("deleteAccount", () => {
  it("removes the user and every row they own, in every user-owned table", async () => {
    const before = await ownedRowCounts(db.prisma);
    const ada = await createPopulatedUser(db.prisma, "ada@example.com");
    const populated = await ownedRowCounts(db.prisma);
    // Sanity: the fixture really does populate each table, so zero afterwards means something.
    expect(populated).toMatchObject({
      users: before.users + 1,
      sessions: 2,
      answers: 4,
      feedback: 3,
      scores: 6,
      jobs: 1,
      budgets: 1,
      cards: 1,
    });

    const deletion = await deleteAccount(db.prisma, ada.id);

    expect(deletion).toEqual({
      removed: { sessions: 2, answers: 4, feedback: 3, reviewCards: 1 },
    });
    expect(await ownedRowCounts(db.prisma)).toEqual(before);
  });

  it("leaves other users, and the shared question bank, exactly as they were", async () => {
    const ada = await createPopulatedUser(db.prisma, "ada@example.com");
    const ben = await createPopulatedUser(db.prisma, "ben@example.com");
    const withBenOnly = async () => ({
      counts: await ownedRowCounts(db.prisma),
      ben: await db.prisma.practiceSession.findMany({
        where: { userId: ben.id },
        include: { answers: { include: { feedback: { include: { scores: true } } } } },
        orderBy: { startedAt: "asc" },
      }),
    });
    const questions = await db.prisma.question.count();
    const companies = await db.prisma.company.count();

    await deleteAccount(db.prisma, ada.id);

    const after = await withBenOnly();
    expect(after.counts).toMatchObject({
      users: 1,
      sessions: 2,
      answers: 4,
      feedback: 3,
      scores: 6,
      jobs: 1,
      budgets: 1,
      cards: 1,
      questions,
    });
    expect(after.ben.map((session) => session.id).sort()).toEqual([...ben.sessionIds].sort());
    expect(await db.prisma.company.count()).toBe(companies);
    expect(await db.prisma.user.findUnique({ where: { email: "ben@example.com" } })).not.toBeNull();
  });

  it("is idempotent: deleting an account that is already gone reports nothing removed", async () => {
    const ada = await createPopulatedUser(db.prisma, "ada@example.com");

    expect(await deleteAccount(db.prisma, ada.id)).not.toBeNull();
    expect(await deleteAccount(db.prisma, ada.id)).toBeNull();
    expect(await deleteAccount(db.prisma, "never-existed")).toBeNull();
  });

  it("deletes an account with no activity", async () => {
    const blank = await db.prisma.user.create({ data: { email: "blank@example.com" } });
    expect(await deleteAccount(db.prisma, blank.id)).toEqual({
      removed: { sessions: 0, answers: 0, feedback: 0, reviewCards: 0 },
    });
    expect(await db.prisma.user.count({ where: { id: blank.id } })).toBe(0);
  });

  it("lets two concurrent deletions of the same account both finish, one reporting it gone", async () => {
    const ada = await createPopulatedUser(db.prisma, "ada@example.com");

    const results = await Promise.all([
      deleteAccount(db.prisma, ada.id),
      deleteAccount(db.prisma, ada.id),
    ]);

    expect(results.filter((result) => result !== null)).toHaveLength(1);
    expect(await db.prisma.practiceSession.count({ where: { userId: ada.id } })).toBe(0);
  });

  it("frees the email, so signing in again creates a fresh, empty account", async () => {
    const ada = await createPopulatedUser(db.prisma, "ada@example.com");
    await deleteAccount(db.prisma, ada.id);

    const again = await db.prisma.user.create({ data: { email: "ada@example.com" } });

    expect(again.id).not.toBe(ada.id);
    expect(await db.prisma.practiceSession.count({ where: { userId: again.id } })).toBe(0);
  });
});
