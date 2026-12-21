// @vitest-environment node
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { requireAdmin } from "@/auth";
import { getPrisma } from "@/lib/db";
import { EXPORT_FORMAT } from "@/lib/questions/transfer";
import { MAX_IMPORT_BYTES } from "@/lib/questions/transfer";
import { seedQuestionBank } from "@/lib/seed/seed";
import { createTestDatabase, type TestDatabase } from "@/test/db";

import { importQuestionsAction, saveQuestionAction, type EditorState } from "./actions";

vi.mock("@/auth", () => ({ requireAdmin: vi.fn() }));
vi.mock(import("@/lib/db"), async (importOriginal) => ({
  ...(await importOriginal()),
  getPrisma: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  }),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));

let db: TestDatabase;
const idle: EditorState = { issues: [], values: null };

beforeAll(async () => {
  db = await createTestDatabase();
  await seedQuestionBank(db.prisma, {
    companies: [{ slug: "stripe", name: "Stripe" }],
    questions: [],
  });
});

afterAll(async () => {
  await db.dispose();
});

beforeEach(() => {
  vi.mocked(getPrisma).mockReturnValue(db.prisma);
  vi.mocked(requireAdmin).mockResolvedValue({
    id: "admin",
    email: "root@example.com",
    name: null,
    image: null,
    demoExpiresAt: null,
  });
  vi.mocked(revalidatePath).mockClear();
});

function form(entries: Record<string, string | string[] | Blob>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) {
    for (const item of Array.isArray(value) ? value : [value]) data.append(key, item);
  }
  return data;
}

const fields = {
  slug: "design-a-queue",
  title: "Design a job queue",
  prompt: "Design a durable job queue with retries, delays and a dead-letter state.",
  category: "SYSTEM_DESIGN",
  difficulty: "MEDIUM",
  timeLimitMinutes: "",
  companies: ["stripe"],
};

describe("saveQuestionAction", () => {
  it("is admin-only: a non-admin is stopped before anything is read or written", async () => {
    vi.mocked(requireAdmin).mockRejectedValue(new Error("NEXT_NOT_FOUND"));

    await expect(saveQuestionAction(idle, form({ mode: "create", ...fields }))).rejects.toThrow(
      "NEXT_NOT_FOUND",
    );
    expect(await db.prisma.question.count({ where: { slug: fields.slug } })).toBe(0);
  });

  it("creates a question, refreshes the cached pages and redirects to its editor", async () => {
    await expect(saveQuestionAction(idle, form({ mode: "create", ...fields }))).rejects.toThrow(
      "NEXT_REDIRECT:/admin/questions/design-a-queue?saved=created",
    );

    expect(await db.prisma.question.findUnique({ where: { slug: fields.slug } })).toMatchObject({
      version: 1,
      timeLimitSec: 45 * 60,
    });
    expect(revalidatePath).toHaveBeenCalledWith("/questions", "layout");
    expect(redirect).toHaveBeenCalled();
  });

  it("returns what was typed, with the reasons, when validation fails", async () => {
    const result = await saveQuestionAction(
      idle,
      form({ mode: "create", ...fields, slug: "Bad Slug", title: "Keep my title" }),
    );

    expect(result.issues.join("\n")).toMatch(/slug: must be lowercase kebab-case/);
    expect(result.values).toMatchObject({ slug: "Bad Slug", title: "Keep my title" });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("reports unparseable fields before touching the database", async () => {
    const result = await saveQuestionAction(
      idle,
      form({ mode: "create", ...fields, slug: "other-queue", examples: "{nope" }),
    );

    expect(result.issues).toEqual(["examples: not valid JSON"]);
    expect(await db.prisma.question.count({ where: { slug: "other-queue" } })).toBe(0);
  });

  it("reports a taken slug", async () => {
    const result = await saveQuestionAction(idle, form({ mode: "create", ...fields }));

    expect(result.issues).toEqual(["slug: a question with this slug already exists"]);
  });

  describe("editing", () => {
    const edit = (changes: Record<string, string>, expectedVersion = "1") =>
      form({
        mode: "edit",
        originalSlug: fields.slug,
        expectedVersion,
        ...fields,
        ...changes,
      });

    it("makes a new version when the prompt changes, and says so in the redirect", async () => {
      await expect(
        saveQuestionAction(
          idle,
          edit({ prompt: "Design a durable job queue. Add exactly-once delivery to the scope." }),
        ),
      ).rejects.toThrow("NEXT_REDIRECT:/admin/questions/design-a-queue?saved=updated");

      expect(
        (await db.prisma.question.findUniqueOrThrow({ where: { slug: fields.slug } })).version,
      ).toBe(2);
    });

    it("refuses a save over a newer version and offers to reload", async () => {
      const result = await saveQuestionAction(idle, edit({ title: "Stale edit" }, "1"));

      expect(result.currentVersion).toBe(2);
      expect(result.issues[0]).toMatch(/Someone saved version 2 while you were editing/);
      expect(result.values?.title).toBe("Stale edit");
    });

    it("needs the version the editor loaded", async () => {
      const result = await saveQuestionAction(idle, edit({}, "not-a-number"));
      expect(result.issues[0]).toMatch(/missing its version/);
    });

    it("says when the question no longer exists", async () => {
      const result = await saveQuestionAction(
        idle,
        form({
          mode: "edit",
          originalSlug: "ghost",
          expectedVersion: "1",
          ...fields,
          slug: "ghost",
        }),
      );
      expect(result.issues).toEqual(["This question no longer exists."]);
    });
  });
});

describe("importQuestionsAction", () => {
  const state = { stage: "idle" } as const;
  const file = (text: string) => new File([text], "bank.json", { type: "application/json" });
  const bank = JSON.stringify({
    format: EXPORT_FORMAT,
    formatVersion: 1,
    companies: [],
    questions: [
      {
        slug: "imported-one",
        title: "Imported question",
        prompt: "A question that arrives through the admin import tool.",
        category: "BEHAVIORAL",
        difficulty: "EASY",
        companies: [],
      },
    ],
  });

  it("is admin-only", async () => {
    vi.mocked(requireAdmin).mockRejectedValue(new Error("NEXT_NOT_FOUND"));

    await expect(
      importQuestionsAction(state, form({ intent: "preview", file: file(bank) })),
    ).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("previews without writing, then applies the payload the preview returned", async () => {
    const preview = await importQuestionsAction(
      state,
      form({ intent: "preview", file: file(bank) }),
    );

    expect(preview).toMatchObject({
      stage: "preview",
      report: { applied: false, counts: { created: 1 } },
      payload: bank,
    });
    expect(await db.prisma.question.count({ where: { slug: "imported-one" } })).toBe(0);
    expect(revalidatePath).not.toHaveBeenCalled();

    const applied = await importQuestionsAction(
      state,
      form({ intent: "apply", payload: (preview as { payload: string }).payload }),
    );

    expect(applied).toMatchObject({ stage: "applied", report: { applied: true } });
    expect(await db.prisma.question.count({ where: { slug: "imported-one" } })).toBe(1);
    expect(revalidatePath).toHaveBeenCalledWith("/questions", "layout");
  });

  it("validates the payload again on apply: it is only text the browser sent back", async () => {
    const result = await importQuestionsAction(
      state,
      form({
        intent: "apply",
        payload: JSON.stringify({ format: EXPORT_FORMAT, formatVersion: 1 }),
      }),
    );

    expect(result.stage).toBe("invalid");
    expect(await db.prisma.question.count({ where: { slug: "imported-one" } })).toBe(1);
  });

  it("asks for a file, and refuses an empty or oversized one", async () => {
    const none = await importQuestionsAction(state, form({ intent: "preview" }));
    const empty = await importQuestionsAction(state, form({ intent: "preview", file: file("") }));
    const big = await importQuestionsAction(
      state,
      form({ intent: "preview", file: file(" ".repeat(MAX_IMPORT_BYTES + 1)) }),
    );

    expect(none).toEqual({ stage: "invalid", issues: ["Choose a JSON file to import."] });
    expect(empty).toEqual(none);
    expect(big).toMatchObject({
      stage: "invalid",
      issues: [expect.stringMatching(/larger than 1 MB/)],
    });
  });

  it("reports why an invalid file was refused", async () => {
    const result = await importQuestionsAction(
      state,
      form({ intent: "preview", file: file("{ not json") }),
    );

    expect(result).toEqual({ stage: "invalid", issues: ["file is not valid JSON"] });
  });
});
