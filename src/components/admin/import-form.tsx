"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";

import type { ImportState } from "@/app/admin/questions/actions";
import type { ImportReport } from "@/lib/questions/transfer";

function Submit({ children, primary = true }: { children: string; primary?: boolean }) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      aria-busy={pending}
      className={
        primary
          ? "bg-accent text-background rounded-md px-4 py-2 text-sm font-semibold transition-opacity hover:opacity-90 disabled:cursor-wait disabled:opacity-60"
          : "border-border rounded-md border px-4 py-2 text-sm font-medium disabled:cursor-wait disabled:opacity-60"
      }
    >
      {pending ? "Working…" : children}
    </button>
  );
}

const outcomeLabel = { created: "New", updated: "New version", unchanged: "Unchanged" } as const;

function Report({ report }: { report: ImportReport }) {
  const { counts } = report;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm" aria-live="polite">
        {report.applied ? "Imported" : "Would import"}: {counts.created} new, {counts.updated} with
        a new version, {counts.unchanged} unchanged.
        {report.companiesCreated > 0 ? ` ${report.companiesCreated} new companies.` : ""}
        {report.companiesRenamed > 0 ? ` ${report.companiesRenamed} companies renamed.` : ""}
      </p>
      <table className="w-full text-left text-sm">
        <caption className="sr-only">Questions in the file and what happens to each</caption>
        <thead className="text-muted text-xs uppercase">
          <tr>
            <th scope="col" className="py-1 pr-3">
              Question
            </th>
            <th scope="col" className="py-1 pr-3">
              Result
            </th>
            <th scope="col" className="py-1">
              Version
            </th>
          </tr>
        </thead>
        <tbody>
          {report.questions
            .filter((question) => question.outcome !== "unchanged")
            .map((question) => (
              <tr key={question.slug} className="border-border border-t">
                <td className="py-1.5 pr-3">
                  {question.title} <code className="text-muted text-xs">{question.slug}</code>
                </td>
                <td className="py-1.5 pr-3">{outcomeLabel[question.outcome]}</td>
                <td className="py-1.5">v{question.version}</td>
              </tr>
            ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Two steps in one form: choose a file and preview what it would do, then apply it. The
 * preview returns the file's text and the apply step posts it back (a file input is cleared
 * after every submit), and the server validates it again from scratch.
 */
export function ImportForm({
  action,
}: {
  action: (state: ImportState, form: FormData) => Promise<ImportState>;
}) {
  const [state, formAction] = useActionState(action, { stage: "idle" } as ImportState);

  return (
    <div className="flex flex-col gap-6">
      <form action={formAction} className="flex flex-col gap-3">
        <input type="hidden" name="intent" value="preview" />
        <label htmlFor="file" className="text-sm font-medium">
          Question bank file (JSON)
        </label>
        <input
          id="file"
          name="file"
          type="file"
          accept="application/json,.json"
          className="text-sm"
        />
        <div>
          <Submit primary={state.stage !== "preview"}>Preview import</Submit>
        </div>
      </form>

      {state.stage === "invalid" ? (
        <div
          role="alert"
          className="rounded-md border border-rose-600/50 p-4 text-sm text-rose-700 dark:text-rose-300"
        >
          <p className="font-semibold">This file was not imported.</p>
          <ul className="mt-2 list-disc pl-5">
            {state.issues.map((issue) => (
              <li key={issue}>{issue}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {state.stage === "preview" ? (
        <section aria-labelledby="preview-heading" className="flex flex-col gap-4">
          <h2 id="preview-heading" className="text-xl font-semibold">
            Preview
          </h2>
          <Report report={state.report} />
          <form action={formAction} className="flex items-center gap-3">
            <input type="hidden" name="intent" value="apply" />
            <input type="hidden" name="payload" value={state.payload} />
            <Submit>Apply import</Submit>
            <span className="text-muted text-sm">Nothing has been written yet.</span>
          </form>
        </section>
      ) : null}

      {state.stage === "applied" ? (
        <section aria-labelledby="applied-heading" className="flex flex-col gap-4">
          <h2 id="applied-heading" className="text-xl font-semibold">
            Import complete
          </h2>
          <Report report={state.report} />
        </section>
      ) : null}
    </div>
  );
}
