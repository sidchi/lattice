"use client";

import Link from "next/link";
import { useActionState } from "react";
import { useFormStatus } from "react-dom";

import type { EditorState } from "@/app/admin/questions/actions";
import { ADMIN_QUESTIONS_PATH } from "@/lib/admin/paths";
import { categoryChoices, difficultyChoices, type QuestionFormValues } from "@/lib/questions/form";

const field = "border-border bg-background w-full rounded-md border px-3 py-2 text-sm";
const label = "text-sm font-medium";
const hint = "text-muted text-xs";

function SaveButton({ children }: { children: string }) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      aria-busy={pending}
      className="bg-accent text-background rounded-md px-4 py-2 text-sm font-semibold transition-opacity hover:opacity-90 disabled:cursor-wait disabled:opacity-60"
    >
      {pending ? "Saving…" : children}
    </button>
  );
}

export type QuestionEditorProps = {
  action: (state: EditorState, form: FormData) => Promise<EditorState>;
  /** `create` makes a new question; `edit` changes the one named by `originalSlug`. */
  mode: "create" | "edit";
  initial: QuestionFormValues;
  /** The version being edited (edit mode): a save over a newer one is refused. */
  version?: number;
  companies: { slug: string; name: string }[];
};

/**
 * The question form. A plain form posting to a server action, so it works before hydration;
 * `useActionState` only adds the redisplay of what was typed when a save is refused.
 * The slug and category are fixed once a question exists: the slug is its identity, and the
 * category selects the grading rubric.
 */
export function QuestionEditor({ action, mode, initial, version, companies }: QuestionEditorProps) {
  const [state, formAction] = useActionState(action, { issues: [], values: null });
  const values = state.values ?? initial;
  const editing = mode === "edit";
  const issuesId = "editor-issues";

  return (
    <form
      action={formAction}
      className="flex flex-col gap-6"
      aria-describedby={state.issues.length > 0 ? issuesId : undefined}
    >
      <input type="hidden" name="mode" value={mode} />
      {editing ? (
        <>
          <input type="hidden" name="originalSlug" value={initial.slug} />
          <input type="hidden" name="expectedVersion" value={version} />
        </>
      ) : null}

      {state.issues.length > 0 ? (
        <div
          id={issuesId}
          role="alert"
          className="rounded-md border border-rose-600/50 p-4 text-sm text-rose-700 dark:text-rose-300"
        >
          <p className="font-semibold">This was not saved.</p>
          <ul className="mt-2 list-disc pl-5">
            {state.issues.map((issue) => (
              <li key={issue}>{issue}</li>
            ))}
          </ul>
          {state.currentVersion ? (
            <p className="mt-2">
              <Link href={`${ADMIN_QUESTIONS_PATH}/${initial.slug}`} className="underline">
                Reload the latest version
              </Link>
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-col gap-1.5">
        <label htmlFor="slug" className={label}>
          Slug
        </label>
        <input
          id="slug"
          name="slug"
          defaultValue={values.slug}
          readOnly={editing}
          required
          maxLength={80}
          spellCheck={false}
          autoComplete="off"
          className={`${field} ${editing ? "text-muted" : ""}`}
          aria-describedby="slug-hint"
        />
        <p id="slug-hint" className={hint}>
          Lowercase words joined by dashes, for example <code>design-a-job-queue</code>.{" "}
          {editing
            ? "It identifies the question and cannot change."
            : "It cannot be changed later."}
        </p>
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor="title" className={label}>
          Title
        </label>
        <input
          id="title"
          name="title"
          defaultValue={values.title}
          required
          maxLength={120}
          className={field}
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor="prompt" className={label}>
          Prompt
        </label>
        <textarea
          id="prompt"
          name="prompt"
          defaultValue={values.prompt}
          required
          rows={7}
          className={field}
          aria-describedby="prompt-hint"
        />
        <p id="prompt-hint" className={hint}>
          What the candidate is asked. Editing it creates a new version; people who already answered
          keep the wording they saw.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="category" className={label}>
            Category
          </label>
          <select
            id="category"
            name={editing ? undefined : "category"}
            defaultValue={values.category}
            disabled={editing}
            className={field}
          >
            {categoryChoices.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
          </select>
          {editing ? <input type="hidden" name="category" value={values.category} /> : null}
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="difficulty" className={label}>
            Difficulty
          </label>
          <select
            id="difficulty"
            name="difficulty"
            defaultValue={values.difficulty}
            className={field}
          >
            {difficultyChoices.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="timeLimitMinutes" className={label}>
            Time box (minutes)
          </label>
          <input
            id="timeLimitMinutes"
            name="timeLimitMinutes"
            defaultValue={values.timeLimitMinutes}
            inputMode="decimal"
            placeholder="Category default"
            className={field}
          />
        </div>
      </div>

      <fieldset className="flex flex-col gap-2">
        <legend className={label}>Commonly associated with</legend>
        <ul className="flex flex-wrap gap-x-5 gap-y-2">
          {companies.map((company) => (
            <li key={company.slug}>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  name="companies"
                  value={company.slug}
                  defaultChecked={values.companies.includes(company.slug)}
                />
                {company.name}
              </label>
            </li>
          ))}
        </ul>
        <p className={hint}>Tags are filter metadata. Changing them does not create a version.</p>
      </fieldset>

      <fieldset className="border-border flex flex-col gap-4 rounded-lg border p-4">
        <legend className={`${label} px-1`}>Runnable coding question (optional)</legend>
        <p className={hint}>
          Coding questions only. Give the function the candidate defines and example tests the
          in-browser runner calls it with; leave both empty for a free-text question.
        </p>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="functionName" className={label}>
            Function name
          </label>
          <input
            id="functionName"
            name="functionName"
            defaultValue={values.functionName}
            spellCheck={false}
            autoComplete="off"
            className={field}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="examples" className={label}>
            Examples (JSON)
          </label>
          <textarea
            id="examples"
            name="examples"
            defaultValue={values.examples}
            rows={8}
            spellCheck={false}
            className={`${field} font-mono`}
            aria-describedby="examples-hint"
          />
          <p id="examples-hint" className={hint}>
            An array of <code>{`{ "name": "small", "args": [1, 2], "expected": 3 }`}</code>.
            <code> args</code> are the arguments in order; <code>expected</code> is the return
            value.
          </p>
        </div>
      </fieldset>

      <div className="flex flex-wrap items-center gap-3">
        <SaveButton>{editing ? "Save changes" : "Create question"}</SaveButton>
        <Link
          href={ADMIN_QUESTIONS_PATH}
          className="text-accent text-sm underline-offset-4 hover:underline"
        >
          Cancel
        </Link>
      </div>
    </form>
  );
}
