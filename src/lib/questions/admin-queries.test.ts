// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { seedQuestionBank } from "@/lib/seed/seed";
import { createTestDatabase, type TestDatabase } from "@/test/db";
import { createSession } from "@/test/sessions";

import { getEditableQuestion, listAdminQuestions, listCompanies } from "./admin-queries";
import { updateQuestion } from "./authoring";

let db: TestDatabase;

beforeAll(async () => {
  db = await createTestDatabase();
  await seedQuestionBank(db.prisma);
});

afterAll(async () => {
  await db.dispose();
});

describe("listAdminQuestions", () => {
  it("lists every question by title with its version, kind and answer count", async () => {
    const owner = (await db.prisma.user.create({ data: { email: "ada@example.com" } })).id;
    await createSession(db.prisma, { owner });

    const { rows, total } = await listAdminQuestions(db.prisma);

    expect(total).toBe(rows.length);
    // Ordered by title (the database's collation decides ties between cases, so compare two
    // titles that sort the same under any of them).
    const titles = rows.map((row) => row.title);
    expect(titles.indexOf("Course schedule")).toBeLessThan(titles.indexOf("Two sum"));
    const twoSum = rows.find((row) => row.slug === "two-sum");
    expect(twoSum).toMatchObject({ version: 1, runnable: true, answers: 1, category: "CODING" });
    expect(rows.find((row) => row.slug === "design-rate-limiter")).toMatchObject({
      runnable: false,
      answers: 1,
    });
  });
});

describe("getEditableQuestion", () => {
  it("returns the question with parsed examples, sorted tags and its version history", async () => {
    const question = await getEditableQuestion(db.prisma, "two-sum");

    expect(question).toMatchObject({
      slug: "two-sum",
      category: "CODING",
      version: 1,
      functionName: "twoSum",
      versions: [{ version: 1, current: true }],
    });
    expect(question?.examples.length).toBeGreaterThan(0);
    expect(question?.companies).toEqual([...(question?.companies ?? [])].sort());
  });

  it("includes superseded versions after an edit", async () => {
    const before = (await getEditableQuestion(db.prisma, "design-url-shortener"))!;
    await updateQuestion(db.prisma, "design-url-shortener", before.version, {
      slug: before.slug,
      title: before.title,
      prompt: `${before.prompt} Also cover abuse prevention.`,
      category: before.category,
      difficulty: before.difficulty,
      timeLimitSec: before.timeLimitSec,
      companies: before.companies,
    });

    const after = await getEditableQuestion(db.prisma, "design-url-shortener");

    expect(after?.version).toBe(2);
    expect(after?.versions.map((v) => v.version)).toEqual([2, 1]);
  });

  it("returns null for an unknown slug", async () => {
    expect(await getEditableQuestion(db.prisma, "nope")).toBeNull();
  });
});

describe("listCompanies", () => {
  it("lists companies by name", async () => {
    const companies = await listCompanies(db.prisma);
    expect(companies.map((c) => c.name)).toEqual([...companies.map((c) => c.name)].sort());
    expect(companies).toContainEqual({ slug: "stripe", name: "Stripe" });
  });
});
