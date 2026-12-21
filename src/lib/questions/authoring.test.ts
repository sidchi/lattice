// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { seedQuestionBank } from "@/lib/seed/seed";
import { createTestDatabase, type TestDatabase } from "@/test/db";

import { createQuestion, updateQuestion, validateQuestionInput } from "./authoring";
import { listVersions } from "./versions";

let db: TestDatabase;

beforeAll(async () => {
  db = await createTestDatabase();
});

afterAll(async () => {
  await db.dispose();
});

beforeEach(async () => {
  await db.prisma.questionRevision.deleteMany();
  await db.prisma.answer.deleteMany();
  await db.prisma.practiceSession.deleteMany();
  await db.prisma.question.deleteMany();
  await db.prisma.company.deleteMany();
  await seedQuestionBank(db.prisma, {
    companies: [
      { slug: "stripe", name: "Stripe" },
      { slug: "uber", name: "Uber" },
    ],
    questions: [],
  });
});

const draft = {
  slug: "design-a-queue",
  title: "Design a job queue",
  prompt: "Design a durable job queue with retries, delays and a dead-letter state.",
  category: "SYSTEM_DESIGN",
  difficulty: "MEDIUM",
  companies: ["stripe"],
} as const;

const runnable = {
  slug: "add-two",
  title: "Add two numbers",
  prompt: "Write a function that adds two numbers and returns the sum.",
  category: "CODING",
  difficulty: "EASY",
  companies: [],
  functionName: "add",
  examples: [{ name: "small", args: [1, 2], expected: 3 }],
} as const;

describe("createQuestion", () => {
  it("creates the question at version 1 with the category's default time box and its tags", async () => {
    const result = await createQuestion(db.prisma, draft);

    expect(result).toEqual({
      ok: true,
      value: { slug: "design-a-queue", version: 1, outcome: "created" },
    });
    const row = await db.prisma.question.findUniqueOrThrow({
      where: { slug: "design-a-queue" },
      include: { companies: { include: { company: true } } },
    });
    expect(row.timeLimitSec).toBe(45 * 60);
    expect(row.companies.map((tag) => tag.company.slug)).toEqual(["stripe"]);
    expect(await db.prisma.questionRevision.count()).toBe(0);
  });

  it("stores examples for a runnable coding question", async () => {
    await createQuestion(db.prisma, runnable);

    const row = await db.prisma.question.findUniqueOrThrow({
      where: { slug: "add-two" },
      include: { examples: true },
    });
    expect(row.functionName).toBe("add");
    expect(row.examples).toHaveLength(1);
  });

  it("refuses a slug that is already taken and leaves the existing question alone", async () => {
    await createQuestion(db.prisma, draft);

    const again = await createQuestion(db.prisma, { ...draft, title: "A different title" });

    expect(again).toEqual({ ok: false, error: "slug_taken" });
    expect(
      (await db.prisma.question.findUniqueOrThrow({ where: { slug: draft.slug } })).title,
    ).toBe(draft.title);
  });

  it("reports every field problem at once, in plain words", async () => {
    const result = await createQuestion(db.prisma, { ...draft, slug: "Not A Slug", title: "x" });

    expect(result.ok).toBe(false);
    if (result.ok || result.error !== "invalid") throw new Error("expected invalid");
    expect(result.issues.join("\n")).toMatch(/slug: must be lowercase kebab-case/);
    expect(result.issues.join("\n")).toMatch(/title:/);
    expect(result.issues.join("\n")).not.toMatch(/questions\[0\]/);
    expect(await db.prisma.question.count()).toBe(0);
  });

  it("rejects a company tag that does not exist rather than creating the company", async () => {
    const result = await createQuestion(db.prisma, { ...draft, companies: ["nope"] });

    expect(result).toEqual({
      ok: false,
      error: "invalid",
      issues: [expect.stringMatching(/unknown company "nope"/)],
    });
    expect(await db.prisma.company.count()).toBe(2);
  });

  it("requires functionName and examples together, and only for coding questions", async () => {
    const half = await createQuestion(db.prisma, { ...runnable, examples: undefined });
    const wrongCategory = await createQuestion(db.prisma, {
      ...draft,
      ...runnable,
      category: "BEHAVIORAL",
    });

    for (const result of [half, wrongCategory]) {
      expect(result).toMatchObject({ ok: false, error: "invalid" });
    }
    expect(await db.prisma.question.count()).toBe(0);
  });

  it("rejects input that is not an object at all", async () => {
    expect(await validateQuestionInput(db.prisma, null)).toMatchObject({ ok: false });
  });
});

describe("updateQuestion", () => {
  beforeEach(async () => {
    await createQuestion(db.prisma, draft);
  });

  it("archives the old version and bumps the version when the prompt changes", async () => {
    const result = await updateQuestion(db.prisma, draft.slug, 1, {
      ...draft,
      prompt: "Design a durable job queue. Cover exactly-once delivery and ordering.",
    });

    expect(result).toEqual({
      ok: true,
      value: { slug: draft.slug, version: 2, outcome: "updated" },
    });
    const revision = await db.prisma.questionRevision.findFirstOrThrow();
    expect(revision).toMatchObject({ version: 1, prompt: draft.prompt, title: draft.title });
    expect((await listVersions(db.prisma, revision.questionId)).map((v) => v.version)).toEqual([
      2, 1,
    ]);
  });

  it("does not create a version for a change that is only company tags", async () => {
    const result = await updateQuestion(db.prisma, draft.slug, 1, {
      ...draft,
      companies: ["stripe", "uber"],
    });

    expect(result).toMatchObject({ ok: true, value: { version: 1, outcome: "unchanged" } });
    const row = await db.prisma.question.findUniqueOrThrow({
      where: { slug: draft.slug },
      include: { companies: true },
    });
    expect(row.companies).toHaveLength(2);
    expect(await db.prisma.questionRevision.count()).toBe(0);
  });

  it("does not create a version when nothing changed", async () => {
    const result = await updateQuestion(db.prisma, draft.slug, 1, draft);

    expect(result).toMatchObject({ ok: true, value: { version: 1, outcome: "unchanged" } });
  });

  it("versions a change to the time box or difficulty", async () => {
    const result = await updateQuestion(db.prisma, draft.slug, 1, {
      ...draft,
      difficulty: "HARD",
      timeLimitSec: 50 * 60,
    });

    expect(result).toMatchObject({ ok: true, value: { version: 2 } });
    expect(await db.prisma.questionRevision.findFirstOrThrow()).toMatchObject({
      difficulty: "MEDIUM",
      timeLimitSec: 45 * 60,
    });
  });

  it("archives the previous examples with the revision", async () => {
    await createQuestion(db.prisma, runnable);

    await updateQuestion(db.prisma, "add-two", 1, {
      ...runnable,
      examples: [
        { name: "small", args: [1, 2], expected: 3 },
        { name: "zero", args: [0, 0], expected: 0 },
      ],
    });

    const revision = await db.prisma.questionRevision.findFirstOrThrow({
      where: { question: { slug: "add-two" } },
    });
    expect(JSON.parse(revision.examples)).toEqual([
      { name: "small", args: "[1,2]", expected: "3" },
    ]);
    expect(await db.prisma.codingExample.count({ where: { question: { slug: "add-two" } } })).toBe(
      2,
    );
  });

  it("refuses to overwrite a newer version and reports the current one", async () => {
    await updateQuestion(db.prisma, draft.slug, 1, { ...draft, title: "Design a job queue (v2)" });

    const stale = await updateQuestion(db.prisma, draft.slug, 1, {
      ...draft,
      title: "Design a job queue (stale)",
    });

    expect(stale).toEqual({ ok: false, error: "conflict", currentVersion: 2 });
    expect(
      (await db.prisma.question.findUniqueOrThrow({ where: { slug: draft.slug } })).title,
    ).toBe("Design a job queue (v2)");
  });

  it("lets only one of two concurrent edits of the same version win", async () => {
    const results = await Promise.all([
      updateQuestion(db.prisma, draft.slug, 1, { ...draft, title: "Edit from tab A" }),
      updateQuestion(db.prisma, draft.slug, 1, { ...draft, title: "Edit from tab B" }),
    ]);

    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([
      { ok: false, error: "conflict", currentVersion: 2 },
    ]);
    expect(await db.prisma.questionRevision.count()).toBe(1);
  });

  it("treats a revision-key collision as a conflict, the second line of defence", async () => {
    // The compare-and-set on the version normally stops a losing edit first; if it ever got
    // as far as archiving a version that is already archived, the unique key refuses it.
    const row = await db.prisma.question.findUniqueOrThrow({ where: { slug: draft.slug } });
    await db.prisma.questionRevision.create({
      data: {
        questionId: row.id,
        version: 1,
        title: row.title,
        prompt: row.prompt,
        difficulty: row.difficulty,
        timeLimitSec: row.timeLimitSec,
        examples: "[]",
      },
    });

    const result = await updateQuestion(db.prisma, draft.slug, 1, { ...draft, title: "Loser" });

    expect(result).toEqual({ ok: false, error: "conflict", currentVersion: 1 });
    const after = await db.prisma.question.findUniqueOrThrow({ where: { slug: draft.slug } });
    expect(after).toMatchObject({ title: draft.title, version: 1 });
  });

  it("reports an unknown question", async () => {
    const result = await updateQuestion(db.prisma, "ghost", 1, { ...draft, slug: "ghost" });
    expect(result).toEqual({ ok: false, error: "not_found" });
  });

  it("cannot rename the slug or change the category", async () => {
    const rename = await updateQuestion(db.prisma, draft.slug, 1, { ...draft, slug: "other-slug" });
    const recategorize = await updateQuestion(db.prisma, draft.slug, 1, {
      ...draft,
      category: "BEHAVIORAL",
    });

    expect(rename).toMatchObject({ ok: false, error: "invalid" });
    expect(recategorize).toMatchObject({ ok: false, error: "invalid" });
    expect(
      (await db.prisma.question.findUniqueOrThrow({ where: { slug: draft.slug } })).category,
    ).toBe("SYSTEM_DESIGN");
  });
});
