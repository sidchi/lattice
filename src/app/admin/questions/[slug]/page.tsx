import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { requireAdmin } from "@/auth";
import { QuestionEditor } from "@/components/admin/question-editor";
import { MAIN_CONTENT_ID } from "@/components/layout/skip-link";
import { adminQuestionHref, ADMIN_QUESTIONS_PATH, savedMessage } from "@/lib/admin/paths";
import { getPrisma } from "@/lib/db";
import { getEditableQuestion, listCompanies } from "@/lib/questions/admin-queries";
import { formValuesFromQuestion } from "@/lib/questions/form";

import { saveQuestionAction } from "../actions";

export const metadata: Metadata = { title: "Edit question" };

const dateFormat = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

type Params = { slug: string };
type SearchParams = Record<string, string | string[] | undefined>;

export default async function EditQuestionPage({
  params,
  searchParams,
}: {
  params: Promise<Params>;
  searchParams: Promise<SearchParams>;
}) {
  const { slug } = await params;
  await requireAdmin(adminQuestionHref(slug));
  const prisma = getPrisma();
  const [question, companies, saved] = await Promise.all([
    getEditableQuestion(prisma, slug),
    listCompanies(prisma),
    searchParams.then((query) => savedMessage(query.saved)),
  ]);
  if (!question) notFound();

  return (
    <main
      id={MAIN_CONTENT_ID}
      tabIndex={-1}
      className="mx-auto flex max-w-3xl flex-col gap-8 px-4 py-12 focus:outline-none sm:px-6 sm:py-16"
    >
      <nav aria-label="Breadcrumb" className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        <Link
          href={ADMIN_QUESTIONS_PATH}
          className="text-accent underline-offset-4 hover:underline"
        >
          ← Manage questions
        </Link>
        <Link
          href={`/questions/${question.slug}`}
          className="text-accent underline-offset-4 hover:underline"
        >
          View as a candidate
        </Link>
      </nav>

      <header className="flex flex-col gap-2">
        <h1 className="text-3xl font-bold tracking-tight">Edit question</h1>
        <p className="text-muted text-sm">
          Version {question.version}. Saving a change to the prompt, examples, difficulty or time
          box creates version {question.version + 1}.
        </p>
      </header>

      {saved ? (
        <p
          role="status"
          className="rounded-md border border-emerald-600/40 p-3 text-sm text-emerald-700 dark:text-emerald-300"
        >
          {saved}
        </p>
      ) : null}

      <QuestionEditor
        action={saveQuestionAction}
        mode="edit"
        initial={formValuesFromQuestion({ ...question, examples: question.examples })}
        version={question.version}
        companies={companies}
      />

      <section aria-labelledby="versions-heading" className="flex flex-col gap-3">
        <h2 id="versions-heading" className="text-xl font-semibold">
          Versions
        </h2>
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Versions of this question, newest first</caption>
          <thead className="text-muted text-xs uppercase">
            <tr>
              <th scope="col" className="py-1 pr-3">
                Version
              </th>
              <th scope="col" className="py-1 pr-3">
                Title
              </th>
              <th scope="col" className="py-1 pr-3">
                Replaced
              </th>
              <th scope="col" className="py-1 text-right">
                Answers
              </th>
            </tr>
          </thead>
          <tbody>
            {question.versions.map((version) => (
              <tr key={version.version} className="border-border border-t">
                <td className="py-1.5 pr-3">
                  v{version.version}
                  {version.current ? <span className="text-muted"> (current)</span> : null}
                </td>
                <td className="py-1.5 pr-3">{version.title}</td>
                <td className="py-1.5 pr-3">
                  {version.supersededAt ? `${dateFormat.format(version.supersededAt)} UTC` : "—"}
                </td>
                <td className="py-1.5 text-right">{version.answers}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </main>
  );
}
