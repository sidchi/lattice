import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { EditorState, ImportState } from "@/app/admin/questions/actions";
import { EMPTY_QUESTION_FORM } from "@/lib/questions/form";
import type { ImportReport } from "@/lib/questions/transfer";

import { ImportForm } from "./import-form";
import { QuestionEditor } from "./question-editor";

const companies = [
  { slug: "stripe", name: "Stripe" },
  { slug: "uber", name: "Uber" },
];

describe("QuestionEditor", () => {
  it("posts what was typed, including every ticked company", async () => {
    const action = vi.fn(async (_state: EditorState, form: FormData): Promise<EditorState> => {
      void form;
      return { issues: [], values: null };
    });
    render(
      <QuestionEditor
        action={action}
        mode="create"
        initial={EMPTY_QUESTION_FORM}
        companies={companies}
      />,
    );

    const type = (label: string, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    type("Slug", "design-a-queue");
    type("Title", "Design a job queue");
    type("Prompt", "A prompt long enough to be valid.");
    type("Difficulty", "HARD");
    fireEvent.click(screen.getByRole("checkbox", { name: "Stripe" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Uber" }));
    fireEvent.click(screen.getByRole("button", { name: "Create question" }));

    await waitFor(() => expect(action).toHaveBeenCalled());
    const form = action.mock.calls[0]![1];
    expect(
      Object.fromEntries([...form.entries()].filter(([key]) => key !== "companies")),
    ).toMatchObject({
      mode: "create",
      slug: "design-a-queue",
      title: "Design a job queue",
      category: "SYSTEM_DESIGN",
      difficulty: "HARD",
    });
    expect(form.getAll("companies")).toEqual(["stripe", "uber"]);
  });

  it("keeps the typed values and lists the problems when a save is refused", async () => {
    const action = vi.fn(async (_state: EditorState, form: FormData): Promise<EditorState> => ({
      issues: ["title: String must contain at least 3 character(s)"],
      values: { ...EMPTY_QUESTION_FORM, slug: String(form.get("slug")), title: "x" },
    }));
    render(
      <QuestionEditor
        action={action}
        mode="create"
        initial={EMPTY_QUESTION_FORM}
        companies={companies}
      />,
    );

    for (const [label, value] of [
      ["Slug", "keep-me"],
      ["Title", "x"],
      ["Prompt", "some prompt"],
    ]) {
      fireEvent.change(screen.getByLabelText(label!), { target: { value } });
    }
    fireEvent.click(screen.getByRole("button", { name: "Create question" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("This was not saved.");
    expect(within(alert).getByText(/title: String must contain/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText("Slug")).toHaveValue("keep-me"));
  });

  it("in edit mode sends the version it loaded and the fixed slug and category", async () => {
    const action = vi.fn(async (): Promise<EditorState> => ({ issues: [], values: null }));
    render(
      <QuestionEditor
        action={action}
        mode="edit"
        version={4}
        initial={{
          ...EMPTY_QUESTION_FORM,
          slug: "two-sum",
          title: "Two sum",
          prompt: "Return the indices of two numbers that add up to the target.",
          category: "CODING",
        }}
        companies={companies}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(action).toHaveBeenCalled());
    const form = (action.mock.calls[0] as unknown as [EditorState, FormData])[1];
    expect(form.get("mode")).toBe("edit");
    expect(form.get("originalSlug")).toBe("two-sum");
    expect(form.get("expectedVersion")).toBe("4");
    expect(form.get("category")).toBe("CODING");
    expect(form.get("slug")).toBe("two-sum");
  });

  it("offers a reload link when someone else saved first", async () => {
    const action = vi.fn(async (): Promise<EditorState> => ({
      issues: ["Someone saved version 3 while you were editing."],
      values: { ...EMPTY_QUESTION_FORM, slug: "two-sum" },
      currentVersion: 3,
    }));
    render(
      <QuestionEditor
        action={action}
        mode="edit"
        version={2}
        initial={{
          ...EMPTY_QUESTION_FORM,
          slug: "two-sum",
          title: "Two sum",
          prompt: "Return the indices of two numbers that add up to the target.",
        }}
        companies={companies}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    expect(await screen.findByRole("link", { name: "Reload the latest version" })).toHaveAttribute(
      "href",
      "/admin/questions/two-sum",
    );
  });
});

const report = (overrides: Partial<ImportReport> = {}): ImportReport => ({
  applied: false,
  counts: { created: 1, updated: 1, unchanged: 3 },
  companiesCreated: 1,
  companiesRenamed: 0,
  questions: [
    { slug: "new-one", title: "A new question", outcome: "created", version: 1 },
    { slug: "edited", title: "An edited question", outcome: "updated", version: 3 },
    { slug: "same", title: "Same as before", outcome: "unchanged", version: 1 },
  ],
  ...overrides,
});

describe("ImportForm", () => {
  const file = new File(['{"format":"lattice-question-bank"}'], "bank.json", {
    type: "application/json",
  });

  it("previews, shows only what would change, then applies the file the preview returned", async () => {
    const action = vi.fn(async (_state: ImportState, form: FormData): Promise<ImportState> => {
      if (form.get("intent") === "apply") {
        return { stage: "applied", report: report({ applied: true }) };
      }
      return { stage: "preview", report: report(), payload: "FILE TEXT" };
    });
    render(<ImportForm action={action} />);

    fireEvent.change(screen.getByLabelText("Question bank file (JSON)"), {
      target: { files: [file] },
    });
    fireEvent.click(screen.getByRole("button", { name: "Preview import" }));

    expect(await screen.findByRole("heading", { name: "Preview" })).toBeInTheDocument();
    expect(
      screen.getByText(
        /Would import: 1 new, 1 with a new version, 3 unchanged\. 1 new companies\./,
      ),
    ).toBeInTheDocument();
    const table = screen.getByRole("table");
    expect(within(table).getByText("A new question")).toBeInTheDocument();
    expect(within(table).getByText("v3")).toBeInTheDocument();
    expect(within(table).queryByText("Same as before")).not.toBeInTheDocument();
    expect(screen.getByText("Nothing has been written yet.")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Apply import" }));

    expect(await screen.findByRole("heading", { name: "Import complete" })).toBeInTheDocument();
    expect(screen.getByText(/^Imported: 1 new/)).toBeInTheDocument();
    const applyForm = action.mock.calls[1]![1];
    expect(applyForm.get("intent")).toBe("apply");
    expect(applyForm.get("payload")).toBe("FILE TEXT");
  });

  it("lists every reason a file was refused", async () => {
    const action = vi.fn(async (): Promise<ImportState> => ({
      stage: "invalid",
      issues: ["questions[0].slug: must be lowercase kebab-case", 'duplicate question slug "dupe"'],
    }));
    render(<ImportForm action={action} />);

    fireEvent.change(screen.getByLabelText("Question bank file (JSON)"), {
      target: { files: [file] },
    });
    fireEvent.click(screen.getByRole("button", { name: "Preview import" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("This file was not imported.");
    expect(within(alert).getAllByRole("listitem")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Apply import" })).not.toBeInTheDocument();
  });
});
