import type { Metadata } from "next";
import Link from "next/link";

import { requireAdmin } from "@/auth";
import { MAIN_CONTENT_ID } from "@/components/layout/skip-link";
import {
  adminQuestionHref,
  ADMIN_EXPORT_PATH,
  ADMIN_IMPORT_PATH,
  ADMIN_NEW_QUESTION_PATH,
  ADMIN_QUESTIONS_PATH,
} from "@/lib/admin/paths";
import { getPrisma } from "@/lib/db";
import { categoryLabel, difficultyLabel } from "@/lib/questions/filters";
import { ADMIN_LIST_LIMIT, listAdminQuestions } from "@/lib/questions/admin-queries";

export const metadata: Metadata = { title: "Manage questions" };

const button = "border-border rounded-md border px-4 py-2 text-sm font-medium";

export default async function AdminQuestionsPage() {
  await requireAdmin(ADMIN_QUESTIONS_PATH);
  const { rows, total } = await listAdminQuestions(getPrisma());

  return (
    <main
      id={MAIN_CONTENT_ID}
      tabIndex={-1}
      className="mx-auto flex max-w-5xl flex-col gap-8 px-4 py-12 focus:outline-none sm:px-6 sm:py-16"
    >
      <header className="flex flex-col gap-2">
        <h1 className="text-3xl font-bold tracking-tight">Manage questions</h1>
        <p className="text-muted">
          Create and edit the question bank. Editing a question&apos;s prompt, examples or time box
          makes a new version; answers already given keep the version they were asked.
        </p>
      </header>

      <div className="flex flex-wrap gap-3">
        <Link
          href={ADMIN_NEW_QUESTION_PATH}
          className="bg-accent text-background rounded-md px-4 py-2 text-sm font-semibold"
        >
          New question
        </Link>
        <Link href={ADMIN_IMPORT_PATH} className={button}>
          Import JSON
        </Link>
        {/* A download, not a page: a plain anchor avoids a client-side navigation to a file. */}
        <a href={ADMIN_EXPORT_PATH} download className={button}>
          Export JSON
        </a>
      </div>

      <table className="w-full text-left text-sm">
        <caption className="text-muted pb-2 text-left text-sm">
          {total} questions{total > rows.length ? `, showing the first ${ADMIN_LIST_LIMIT}` : ""}
        </caption>
        <thead className="text-muted text-xs uppercase">
          <tr>
            <th scope="col" className="py-2 pr-3">
              Question
            </th>
            <th scope="col" className="py-2 pr-3">
              Category
            </th>
            <th scope="col" className="py-2 pr-3">
              Difficulty
            </th>
            <th scope="col" className="py-2 pr-3">
              Version
            </th>
            <th scope="col" className="py-2 text-right">
              Answers
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.slug} className="border-border border-t">
              <td className="py-2 pr-3">
                <Link
                  href={adminQuestionHref(row.slug)}
                  className="text-accent font-medium underline-offset-4 hover:underline"
                >
                  {row.title}
                </Link>
                <div className="text-muted text-xs">
                  <code>{row.slug}</code>
                  {row.runnable ? " · runnable" : ""}
                </div>
              </td>
              <td className="py-2 pr-3">{categoryLabel(row.category)}</td>
              <td className="py-2 pr-3">{difficultyLabel(row.difficulty)}</td>
              <td className="py-2 pr-3">v{row.version}</td>
              <td className="py-2 text-right">{row.answers}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </main>
  );
}
