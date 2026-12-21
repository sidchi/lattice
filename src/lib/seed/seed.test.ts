// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "@/test/db";

import { companies, questions } from "./questions";
import type { QuestionSeed } from "./schema";
import { SeedDataError } from "./schema";
import { seedQuestionBank, writeQuestionBank } from "./seed";
import { VersionConflictError } from "@/lib/questions/versions";

let db: TestDatabase;

beforeEach(async () => {
  db = await createTestDatabase();
});

afterEach(async () => {
  await db.dispose();
});

describe("seedQuestionBank", () => {
  it("loads every company, question and company tag", async () => {
    const summary = await seedQuestionBank(db.prisma);

    expect(summary).toEqual({
      companies: companies.length,
      questionsCreated: questions.length,
      questionsUpdated: 0,
      questionsUnchanged: 0,
    });
    expect(await db.prisma.company.count()).toBe(companies.length);
    expect(await db.prisma.question.count()).toBe(questions.length);
    expect(await db.prisma.questionCompany.count()).toBe(
      questions.reduce((n, q) => n + q.companies.length, 0),
    );
  });

  it("is idempotent", async () => {
    await seedQuestionBank(db.prisma);
    const summary = await seedQuestionBank(db.prisma);

    expect(summary.questionsCreated).toBe(0);
    expect(summary.questionsUpdated).toBe(0);
    expect(summary.questionsUnchanged).toBe(questions.length);
    expect(await db.prisma.question.count()).toBe(questions.length);
    expect(await db.prisma.company.count()).toBe(companies.length);
  });

  it("applies the default time limit unless a question overrides it", async () => {
    const base: QuestionSeed = {
      slug: "quick-one",
      title: "Quick one",
      prompt: "A short coding warm-up that should not take long.",
      category: "CODING",
      difficulty: "EASY",
      companies: [],
    };
    await seedQuestionBank(db.prisma, {
      companies: [],
      questions: [base, { ...base, slug: "custom-limit", timeLimitSec: 600 }],
    });

    const rows = await db.prisma.question.findMany({
      select: { slug: true, timeLimitSec: true },
      orderBy: { slug: "asc" },
    });
    expect(rows).toEqual([
      { slug: "custom-limit", timeLimitSec: 600 },
      { slug: "quick-one", timeLimitSec: 20 * 60 },
    ]);
  });

  it("updates edited questions in place and replaces their company tags", async () => {
    await seedQuestionBank(db.prisma);
    const before = await db.prisma.question.findUniqueOrThrow({ where: { slug: "two-sum" } });

    const edited = questions.map((q) =>
      q.slug === "two-sum" ? { ...q, title: "Two sum (revised)", companies: ["stripe"] } : q,
    );
    await seedQuestionBank(db.prisma, { companies, questions: edited });

    const after = await db.prisma.question.findUniqueOrThrow({
      where: { slug: "two-sum" },
      include: { companies: { include: { company: true } } },
    });
    expect(after.id).toBe(before.id);
    expect(after.title).toBe("Two sum (revised)");
    expect(after.companies.map((c) => c.company.slug)).toEqual(["stripe"]);
  });

  it("keeps questions that were removed from the seed data", async () => {
    await seedQuestionBank(db.prisma);
    await seedQuestionBank(db.prisma, { companies, questions: questions.slice(1) });

    expect(await db.prisma.question.count()).toBe(questions.length);
  });

  it("validates before writing anything", async () => {
    const bad = { companies, questions: [...questions, questions[0]!] };

    await expect(seedQuestionBank(db.prisma, bad)).rejects.toThrow(SeedDataError);
    expect(await db.prisma.question.count()).toBe(0);
  });

  it("supports filtering by company, category and difficulty", async () => {
    await seedQuestionBank(db.prisma);

    const stripeHard = await db.prisma.question.findMany({
      where: {
        difficulty: "HARD",
        category: "SYSTEM_DESIGN",
        companies: { some: { company: { slug: "stripe" } } },
      },
      select: { slug: true },
      orderBy: { slug: "asc" },
    });
    expect(stripeHard.map((q) => q.slug)).toEqual([
      "design-payment-idempotency",
      "design-subscription-billing",
    ]);
  });
});

describe("runnable coding questions", () => {
  const runnable: QuestionSeed = {
    slug: "add-two",
    title: "Add two numbers",
    prompt: "Write a function that adds two numbers and returns the sum.",
    category: "CODING",
    difficulty: "EASY",
    companies: [],
    functionName: "add",
    examples: [
      { name: "small", args: [1, 2], expected: 3 },
      { name: "negative", args: [-1, 1], expected: 0 },
    ],
  };
  const data = (question: QuestionSeed) => ({ companies: [], questions: [question] });

  it("stores the function name and the examples in order, as JSON text", async () => {
    await seedQuestionBank(db.prisma, data(runnable));

    const row = await db.prisma.question.findUniqueOrThrow({
      where: { slug: "add-two" },
      select: {
        functionName: true,
        examples: {
          orderBy: { position: "asc" },
          select: { position: true, name: true, args: true, expected: true },
        },
      },
    });
    expect(row).toEqual({
      functionName: "add",
      examples: [
        { position: 0, name: "small", args: "[1,2]", expected: "3" },
        { position: 1, name: "negative", args: "[-1,1]", expected: "0" },
      ],
    });
  });

  it("replaces examples on re-seed and clears them when they are removed", async () => {
    await seedQuestionBank(db.prisma, data(runnable));
    await seedQuestionBank(
      db.prisma,
      data({ ...runnable, examples: [{ name: "only", args: [2, 2], expected: 4 }] }),
    );
    expect((await db.prisma.codingExample.findMany()).map((example) => example.name)).toEqual([
      "only",
    ]);

    const plain: QuestionSeed = { ...runnable, functionName: undefined, examples: undefined };
    await seedQuestionBank(db.prisma, data(plain));
    expect(await db.prisma.codingExample.count()).toBe(0);
    expect(
      (await db.prisma.question.findUniqueOrThrow({ where: { slug: "add-two" } })).functionName,
    ).toBeNull();
  });

  it("seeds examples for the bank's runnable questions and leaves the rest free-text", async () => {
    await seedQuestionBank(db.prisma);
    const runnableRows = await db.prisma.question.findMany({
      where: { functionName: { not: null } },
      select: { slug: true, category: true, _count: { select: { examples: true } } },
    });
    expect(runnableRows.length).toBeGreaterThanOrEqual(10);
    for (const row of runnableRows) {
      expect(row.category).toBe("CODING");
      expect(row._count.examples).toBeGreaterThanOrEqual(5);
    }
    const design = await db.prisma.question.findFirstOrThrow({
      where: { category: "SYSTEM_DESIGN" },
    });
    expect(design.functionName).toBeNull();
  });

  it("deletes a question's examples with the question", async () => {
    await seedQuestionBank(db.prisma, data(runnable));
    await db.prisma.question.delete({ where: { slug: "add-two" } });
    expect(await db.prisma.codingExample.count()).toBe(0);
  });
});

describe("writeQuestionBank concurrency", () => {
  const base: QuestionSeed = {
    slug: "race-me",
    title: "Race me",
    prompt: "A question two writers try to change at the same moment.",
    category: "BEHAVIORAL",
    difficulty: "EASY",
    companies: [],
  };
  const edited = {
    ...base,
    prompt: "A question two writers try to change at the same moment (edited).",
  };

  it("refuses a write based on a version that is no longer current", async () => {
    await seedQuestionBank(db.prisma, { companies: [], questions: [base] });
    await seedQuestionBank(db.prisma, { companies: [], questions: [edited] }); // now version 2

    await expect(
      db.prisma.$transaction((tx) =>
        writeQuestionBank(
          tx,
          { companies: [], questions: [{ ...base, title: "Stale" }] },
          { expectedVersions: new Map([["race-me", 1]]) },
        ),
      ),
    ).rejects.toThrow(VersionConflictError);
    expect((await db.prisma.question.findUniqueOrThrow({ where: { slug: "race-me" } })).title).toBe(
      "Race me",
    );
  });

  it("changes nothing when another writer commits between the read and the update", async () => {
    // Postgres runs READ COMMITTED: a transaction can read version 1, and by the time it
    // updates, another has committed version 2. The update is compare-and-set on the version it
    // read, so it must match no row, write no revision, and fail. Simulated by making the
    // update report that it matched nothing, which is what the database returns in that case.
    await seedQuestionBank(db.prisma, { companies: [], questions: [base] });

    await expect(
      db.prisma.$transaction((tx) => {
        const lostRace = new Proxy(tx, {
          get(target, property, receiver) {
            if (property !== "question") return Reflect.get(target, property, receiver);
            return new Proxy(target.question, {
              get(question, method) {
                return method === "updateMany"
                  ? async () => ({ count: 0 })
                  : Reflect.get(question, method).bind(question);
              },
            });
          },
        });
        return writeQuestionBank(lostRace, { companies: [], questions: [edited] });
      }),
    ).rejects.toThrow(VersionConflictError);

    expect(await db.prisma.questionRevision.count()).toBe(0);
    expect(
      await db.prisma.question.findUniqueOrThrow({ where: { slug: "race-me" } }),
    ).toMatchObject({
      version: 1,
      prompt: base.prompt,
    });
  });
});
