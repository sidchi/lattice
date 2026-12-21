// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { seedQuestionBank } from "@/lib/seed/seed";
import { createTestDatabase, type TestDatabase } from "@/test/db";

import {
  EXPORT_FORMAT,
  EXPORT_VERSION,
  exportQuestionBank,
  importQuestionBank,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_QUESTIONS,
} from "./transfer";

let db: TestDatabase;

beforeEach(async () => {
  db = await createTestDatabase();
});

afterEach(async () => {
  await db.dispose();
});

const NOW = new Date("2026-12-21T09:00:00.000Z");

describe("exportQuestionBank", () => {
  it("writes the format envelope, companies and questions in slug order", async () => {
    await seedQuestionBank(db.prisma);

    const doc = await exportQuestionBank(db.prisma, { now: NOW });

    expect(doc).toMatchObject({
      format: EXPORT_FORMAT,
      formatVersion: EXPORT_VERSION,
      exportedAt: NOW.toISOString(),
    });
    const slugs = doc.questions.map((q) => q.slug);
    expect(slugs).toEqual([...slugs].sort());
    expect(doc.questions.length).toBeGreaterThan(40);
    const twoSum = doc.questions.find((q) => q.slug === "two-sum");
    expect(twoSum?.functionName).toBe("twoSum");
    expect(twoSum?.examples?.length).toBeGreaterThan(0);
    const design = doc.questions.find((q) => q.slug === "design-rate-limiter");
    expect(design).not.toHaveProperty("functionName");
    expect(design?.companies).toEqual(["cloudflare", "stripe"]);
  });

  it("carries no ids, versions or timestamps", async () => {
    await seedQuestionBank(db.prisma);
    const text = JSON.stringify(await exportQuestionBank(db.prisma));
    expect(text).not.toMatch(/"id"|"version"|createdAt|updatedAt/);
  });
});

describe("import", () => {
  it("round-trips: an export imported into an empty database recreates the bank", async () => {
    await seedQuestionBank(db.prisma);
    const text = JSON.stringify(await exportQuestionBank(db.prisma));
    const other = await createTestDatabase();
    try {
      const result = await importQuestionBank(other.prisma, text, { apply: true });

      expect(result).toMatchObject({ ok: true, report: { applied: true } });
      const again = await exportQuestionBank(other.prisma, { now: NOW });
      const first = await exportQuestionBank(db.prisma, { now: NOW });
      expect(again).toEqual(first);
    } finally {
      await other.dispose();
    }
  });

  it("is idempotent: importing the same file again changes nothing", async () => {
    await seedQuestionBank(db.prisma);
    const text = JSON.stringify(await exportQuestionBank(db.prisma));

    const result = await importQuestionBank(db.prisma, text, { apply: true });

    if (!result.ok) throw new Error(result.issues.join("; "));
    expect(result.report.counts).toMatchObject({ created: 0, updated: 0 });
    expect(result.report.counts.unchanged).toBe(result.report.questions.length);
    expect(await db.prisma.questionRevision.count()).toBe(0);
  });

  const minimal = (overrides: object = {}) =>
    JSON.stringify({
      format: EXPORT_FORMAT,
      formatVersion: EXPORT_VERSION,
      companies: [{ slug: "acme", name: "Acme" }],
      questions: [
        {
          slug: "tell-a-story",
          title: "Tell a story",
          prompt: "Tell me about a time you changed your mind after new evidence.",
          category: "BEHAVIORAL",
          difficulty: "EASY",
          companies: ["acme"],
        },
      ],
      ...overrides,
    });

  it("previews without writing, and the preview matches what applying then does", async () => {
    const preview = await importQuestionBank(db.prisma, minimal(), { apply: false });

    expect(preview).toMatchObject({
      ok: true,
      report: {
        applied: false,
        counts: { created: 1, updated: 0, unchanged: 0 },
        companiesCreated: 1,
        questions: [{ slug: "tell-a-story", outcome: "created", version: 1 }],
      },
    });
    expect(await db.prisma.question.count()).toBe(0);
    expect(await db.prisma.company.count()).toBe(0);

    const applied = await importQuestionBank(db.prisma, minimal(), { apply: true });
    if (!applied.ok || !preview.ok) throw new Error("expected both to succeed");
    expect({ ...applied.report, applied: false }).toEqual(preview.report);
    expect(await db.prisma.question.count()).toBe(1);
  });

  it("gives a changed question its next version in this database, ignoring any outside version", async () => {
    await importQuestionBank(db.prisma, minimal(), { apply: true });
    const changed = JSON.parse(minimal());
    changed.questions[0].prompt = "Tell me about a time you were wrong and what you did next.";
    changed.questions[0].version = 41; // not part of the format; must be ignored

    const result = await importQuestionBank(db.prisma, JSON.stringify(changed), { apply: true });

    expect(result).toMatchObject({
      ok: true,
      report: {
        counts: { updated: 1 },
        questions: [{ slug: "tell-a-story", outcome: "updated", version: 2 }],
      },
    });
    expect(await db.prisma.questionRevision.count()).toBe(1);
  });

  it("accepts tags for companies already in the database that the file does not list", async () => {
    await seedQuestionBank(db.prisma, {
      companies: [{ slug: "acme", name: "Acme" }],
      questions: [],
    });

    const result = await importQuestionBank(db.prisma, minimal({ companies: [] }), { apply: true });

    expect(result).toMatchObject({ ok: true });
  });

  it("reports a rename when the file gives an existing company slug a new name", async () => {
    await seedQuestionBank(db.prisma, {
      companies: [{ slug: "acme", name: "Acme" }],
      questions: [],
    });

    const result = await importQuestionBank(
      db.prisma,
      minimal({ companies: [{ slug: "acme", name: "Acme Corp" }] }),
      { apply: false },
    );

    expect(result).toMatchObject({
      ok: true,
      report: { companiesRenamed: 1, companiesCreated: 0 },
    });
  });

  it("refuses to change the category of an existing question, and writes nothing", async () => {
    await importQuestionBank(db.prisma, minimal(), { apply: true });
    const changed = JSON.parse(minimal());
    changed.questions[0].category = "SYSTEM_DESIGN";
    changed.questions.push({
      slug: "brand-new",
      title: "Brand new question",
      prompt: "A second question that would otherwise have been created.",
      category: "BEHAVIORAL",
      difficulty: "EASY",
      companies: [],
    });

    const result = await importQuestionBank(db.prisma, JSON.stringify(changed), { apply: true });

    expect(result).toEqual({
      ok: false,
      issues: [
        expect.stringMatching(/"tell-a-story" is BEHAVIORAL and cannot become SYSTEM_DESIGN/),
      ],
    });
    expect(await db.prisma.question.count()).toBe(1);
  });

  it.each<[string, string, RegExp]>([
    ["not JSON", "{nope", /not valid JSON/],
    [
      "a different format",
      JSON.stringify({ format: "other", formatVersion: 1, questions: [] }),
      /not a lattice-question-bank file/,
    ],
    [
      "a newer format version",
      JSON.stringify({ format: EXPORT_FORMAT, formatVersion: 2, questions: [] }),
      /newer version of Lattice/,
    ],
    [
      "no questions array",
      JSON.stringify({ format: EXPORT_FORMAT, formatVersion: 1 }),
      /questions/,
    ],
  ])("rejects %s", async (_label, text, message) => {
    const result = await importQuestionBank(db.prisma, text, { apply: true });

    expect(result).toMatchObject({ ok: false });
    if (result.ok) return;
    expect(result.issues.join("\n")).toMatch(message);
  });

  it("reports every problem in the file at once, with the position of each", async () => {
    const result = await importQuestionBank(
      db.prisma,
      minimal({
        questions: [
          {
            slug: "Bad Slug",
            title: "ok title",
            prompt: "short",
            category: "CODING",
            difficulty: "EASY",
            companies: [],
          },
          {
            slug: "dupe",
            title: "Duplicate one",
            prompt: "A long enough prompt for the first duplicate.",
            category: "CODING",
            difficulty: "EASY",
            companies: [],
          },
          {
            slug: "dupe",
            title: "Duplicate two",
            prompt: "A long enough prompt for the second duplicate.",
            category: "CODING",
            difficulty: "EASY",
            companies: [],
          },
        ],
      }),
      { apply: true },
    );

    expect(result).toMatchObject({ ok: false });
    if (result.ok) return;
    expect(result.issues.join("\n")).toMatch(/questions\[0\]\.slug/);
    expect(result.issues.join("\n")).toMatch(/questions\[0\]\.prompt/);
    expect(result.issues.join("\n")).toMatch(/duplicate question slug "dupe"/);
    expect(await db.prisma.question.count()).toBe(0);
  });

  it("rejects a file over the size limit and one with too many questions", async () => {
    const big = await importQuestionBank(db.prisma, " ".repeat(MAX_IMPORT_BYTES + 1), {
      apply: false,
    });
    expect(big).toMatchObject({ ok: false, issues: [expect.stringMatching(/larger than 2 MB/)] });

    const many = await importQuestionBank(
      db.prisma,
      minimal({ questions: Array.from({ length: MAX_IMPORT_QUESTIONS + 1 }, () => ({})) }),
      { apply: false },
    );
    expect(many).toMatchObject({ ok: false });
    if (!many.ok) expect(many.issues.join("\n")).toMatch(/at most 500 questions/);
  });
});
