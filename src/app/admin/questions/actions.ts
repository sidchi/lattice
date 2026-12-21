"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireAdmin } from "@/auth";
import { observeAction } from "@/app/observed-action";
import { adminQuestionHref, ADMIN_IMPORT_PATH, ADMIN_QUESTIONS_PATH } from "@/lib/admin/paths";
import { getPrisma } from "@/lib/db";
import { createQuestion, updateQuestion } from "@/lib/questions/authoring";
import { QUESTIONS_PATH } from "@/lib/questions/filters";
import {
  questionInputFromForm,
  readQuestionFormValues,
  type QuestionFormValues,
} from "@/lib/questions/form";
import { importQuestionBank, MAX_IMPORT_BYTES, type ImportReport } from "@/lib/questions/transfer";

/**
 * Server actions for the admin question tools. Like every server action these are public
 * POST endpoints, so each one checks the admin role itself (`requireAdmin`) before reading
 * anything from the request; hiding the pages is not the access control.
 */

export type EditorState = {
  issues: string[];
  /** What the admin typed, so a failed save does not lose it. `null` before the first submit. */
  values: QuestionFormValues | null;
  /** Set when someone else saved a newer version first. */
  currentVersion?: number;
};

/** Public question pages are rendered on demand today; this keeps edits visible if they are ever cached. */
function revalidateQuestionPages(): void {
  revalidatePath(QUESTIONS_PATH, "layout");
  revalidatePath(ADMIN_QUESTIONS_PATH, "layout");
}

function versionField(form: FormData): number | null {
  const raw = form.get("expectedVersion");
  return typeof raw === "string" && /^\d{1,9}$/.test(raw) ? Number(raw) : null;
}

/** Create (`mode=create`) or edit (`mode=edit`, with `originalSlug` and `expectedVersion`). */
export async function saveQuestionAction(
  _previous: EditorState,
  form: FormData,
): Promise<EditorState> {
  return observeAction("saveQuestion", async () => {
    await requireAdmin(ADMIN_QUESTIONS_PATH);
    const values = readQuestionFormValues(form);
    const editing = form.get("mode") === "edit";
    const originalSlug = String(form.get("originalSlug") ?? "");
    const expectedVersion = versionField(form);

    const parsed = questionInputFromForm(values);
    if (!parsed.ok) return { issues: parsed.issues, values };
    if (editing && expectedVersion === null) {
      return { issues: ["Reload the page: this form is missing its version."], values };
    }

    const prisma = getPrisma();
    const result = editing
      ? await updateQuestion(prisma, originalSlug, expectedVersion!, parsed.input)
      : await createQuestion(prisma, parsed.input);

    if (!result.ok) {
      switch (result.error) {
        case "invalid":
          return { issues: result.issues, values };
        case "slug_taken":
          return { issues: ["slug: a question with this slug already exists"], values };
        case "not_found":
          return { issues: ["This question no longer exists."], values };
        case "conflict":
          return {
            issues: [
              `Someone saved version ${result.currentVersion} while you were editing. ` +
                "Reload to see their changes, then make yours again.",
            ],
            values,
            currentVersion: result.currentVersion,
          };
      }
    }

    revalidateQuestionPages();
    redirect(adminQuestionHref(result.value.slug, editing ? result.value.outcome : "created"));
  });
}

export type ImportState =
  | { stage: "idle" }
  | { stage: "invalid"; issues: string[] }
  /** A dry run: `payload` is the file, posted back by the apply step. */
  | { stage: "preview"; report: ImportReport; payload: string }
  | { stage: "applied"; report: ImportReport };

/**
 * `intent=preview` reads the uploaded `file` and reports what importing it would do, writing
 * nothing. `intent=apply` imports the `payload` the preview returned. The apply step
 * re-validates from scratch: the payload is just text the browser sent back.
 */
export async function importQuestionsAction(
  _previous: ImportState,
  form: FormData,
): Promise<ImportState> {
  return observeAction("importQuestions", async () => {
    await requireAdmin(ADMIN_IMPORT_PATH);
    const apply = form.get("intent") === "apply";

    let text: string;
    if (apply) {
      const payload = form.get("payload");
      text = typeof payload === "string" ? payload : "";
    } else {
      const file = form.get("file");
      if (!(file instanceof File) || file.size === 0) {
        return { stage: "invalid", issues: ["Choose a JSON file to import."] };
      }
      if (file.size > MAX_IMPORT_BYTES) {
        return {
          stage: "invalid",
          issues: [`file is larger than ${MAX_IMPORT_BYTES / 1024 / 1024} MB`],
        };
      }
      text = await file.text();
    }

    const result = await importQuestionBank(getPrisma(), text, { apply });
    if (!result.ok) return { stage: "invalid", issues: result.issues };
    if (!apply) return { stage: "preview", report: result.report, payload: text };

    revalidateQuestionPages();
    return { stage: "applied", report: result.report };
  });
}
