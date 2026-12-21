import { render, screen, within } from "@testing-library/react";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { requireAdmin } from "@/auth";
import { updateQuestion } from "@/lib/questions/authoring";
import { getPrisma } from "@/lib/db";
import { seedQuestionBank } from "@/lib/seed/seed";
import { createTestDatabase, type TestDatabase } from "@/test/db";

import EditQuestionPage from "./[slug]/page";
import ImportQuestionsPage from "./import/page";
import NewQuestionPage from "./new/page";
import AdminQuestionsPage from "./page";

vi.mock("@/auth", () => ({ requireAdmin: vi.fn() }));
vi.mock(import("@/lib/db"), async (importOriginal) => ({
  ...(await importOriginal()),
  getPrisma: vi.fn(),
}));
vi.mock("./actions", () => ({ saveQuestionAction: vi.fn(), importQuestionsAction: vi.fn() }));
vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));

let db: TestDatabase;

beforeAll(async () => {
  db = await createTestDatabase();
  await seedQuestionBank(db.prisma);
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
});

const params = (slug: string) => Promise.resolve({ slug });
const query = (values: Record<string, string> = {}) => Promise.resolve(values);

describe("every admin page", () => {
  it.each([
    ["list", () => AdminQuestionsPage()],
    ["new", () => NewQuestionPage()],
    ["edit", () => EditQuestionPage({ params: params("two-sum"), searchParams: query() })],
    ["import", () => ImportQuestionsPage()],
  ])("%s checks the admin role first", async (_name, load) => {
    vi.mocked(requireAdmin).mockRejectedValue(new Error("NEXT_NOT_FOUND"));

    await expect(load()).rejects.toThrow("NEXT_NOT_FOUND");
  });
});

describe("AdminQuestionsPage", () => {
  it("lists the bank with versions and links to the editor, import and export", async () => {
    render(await AdminQuestionsPage());

    expect(screen.getByRole("heading", { level: 1, name: "Manage questions" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "New question" })).toHaveAttribute(
      "href",
      "/admin/questions/new",
    );
    expect(screen.getByRole("link", { name: "Import JSON" })).toHaveAttribute(
      "href",
      "/admin/questions/import",
    );
    expect(screen.getByRole("link", { name: "Export JSON" })).toHaveAttribute(
      "href",
      "/admin/questions/export",
    );
    const row = screen.getByRole("link", { name: "Two sum" }).closest("tr")!;
    expect(within(row).getByRole("link")).toHaveAttribute("href", "/admin/questions/two-sum");
    expect(within(row).getByText("v1")).toBeInTheDocument();
    expect(within(row).getByText(/runnable/)).toBeInTheDocument();
  });
});

describe("NewQuestionPage", () => {
  it("shows an empty form with a slug field and every company to tag", async () => {
    render(await NewQuestionPage());

    expect(screen.getByRole("heading", { level: 1, name: "New question" })).toBeInTheDocument();
    expect(screen.getByLabelText("Slug")).not.toHaveAttribute("readonly");
    expect(screen.getByRole("checkbox", { name: "Stripe" })).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Create question" })).toBeInTheDocument();
  });
});

describe("EditQuestionPage", () => {
  it("fills the form from the question, locks slug and category, and lists versions", async () => {
    render(
      await EditQuestionPage({ params: params("design-rate-limiter"), searchParams: query() }),
    );

    expect(screen.getByLabelText("Slug")).toHaveValue("design-rate-limiter");
    expect(screen.getByLabelText("Slug")).toHaveAttribute("readonly");
    expect(screen.getByLabelText("Category")).toBeDisabled();
    expect(screen.getByLabelText("Title")).toHaveValue("Design a distributed rate limiter");
    expect(screen.getByLabelText("Time box (minutes)")).toHaveValue("45");
    expect(screen.getByRole("checkbox", { name: "Stripe" })).toBeChecked();
    expect(screen.getByRole("link", { name: "View as a candidate" })).toHaveAttribute(
      "href",
      "/questions/design-rate-limiter",
    );
    expect(screen.getByText(/creates version 2/)).toBeInTheDocument();
    const versions = screen.getByRole("table", { name: /Versions of this question/ });
    expect(within(versions).getByText("(current)")).toBeInTheDocument();
  });

  it("shows examples as JSON for a runnable question", async () => {
    render(await EditQuestionPage({ params: params("two-sum"), searchParams: query() }));

    expect(screen.getByLabelText("Function name")).toHaveValue("twoSum");
    expect(
      JSON.parse((screen.getByLabelText("Examples (JSON)") as HTMLTextAreaElement).value),
    ).toEqual(expect.arrayContaining([expect.objectContaining({ name: expect.any(String) })]));
  });

  it("confirms a save and lists the earlier versions after an edit", async () => {
    await updateQuestion(db.prisma, "design-url-shortener", 1, {
      slug: "design-url-shortener",
      title: "Design a URL shortener",
      prompt: "Design a link shortener. Cover the API, key generation, storage and caching.",
      category: "SYSTEM_DESIGN",
      difficulty: "EASY",
      companies: ["google", "amazon"],
    });

    render(
      await EditQuestionPage({
        params: params("design-url-shortener"),
        searchParams: query({ saved: "updated" }),
      }),
    );

    expect(screen.getByRole("status")).toHaveTextContent(/new version/);
    const versions = screen.getByRole("table", { name: /Versions of this question/ });
    expect(within(versions).getAllByRole("row")).toHaveLength(3);
    expect(within(versions).getByText("v1")).toBeInTheDocument();
  });

  it("ignores an unknown saved marker and 404s an unknown slug", async () => {
    render(
      await EditQuestionPage({
        params: params("two-sum"),
        searchParams: query({ saved: "<b>x</b>" }),
      }),
    );
    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    await expect(
      EditQuestionPage({ params: params("nope"), searchParams: query() }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
  });
});

describe("ImportQuestionsPage", () => {
  it("explains the format and offers the file picker", async () => {
    render(await ImportQuestionsPage());

    expect(screen.getByRole("heading", { level: 1, name: "Import questions" })).toBeInTheDocument();
    expect(screen.getByLabelText("Question bank file (JSON)")).toHaveAttribute("type", "file");
    expect(screen.getByRole("button", { name: "Preview import" })).toBeInTheDocument();
  });
});
