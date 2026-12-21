import type { Metadata } from "next";
import Link from "next/link";

import { requireAdmin } from "@/auth";
import { QuestionEditor } from "@/components/admin/question-editor";
import { MAIN_CONTENT_ID } from "@/components/layout/skip-link";
import { ADMIN_NEW_QUESTION_PATH, ADMIN_QUESTIONS_PATH } from "@/lib/admin/paths";
import { getPrisma } from "@/lib/db";
import { listCompanies } from "@/lib/questions/admin-queries";
import { EMPTY_QUESTION_FORM } from "@/lib/questions/form";

import { saveQuestionAction } from "../actions";

export const metadata: Metadata = { title: "New question" };

export default async function NewQuestionPage() {
  await requireAdmin(ADMIN_NEW_QUESTION_PATH);
  const companies = await listCompanies(getPrisma());

  return (
    <main
      id={MAIN_CONTENT_ID}
      tabIndex={-1}
      className="mx-auto flex max-w-3xl flex-col gap-8 px-4 py-12 focus:outline-none sm:px-6 sm:py-16"
    >
      <nav aria-label="Breadcrumb">
        <Link
          href={ADMIN_QUESTIONS_PATH}
          className="text-accent text-sm underline-offset-4 hover:underline"
        >
          ← Manage questions
        </Link>
      </nav>
      <h1 className="text-3xl font-bold tracking-tight">New question</h1>
      <QuestionEditor
        action={saveQuestionAction}
        mode="create"
        initial={EMPTY_QUESTION_FORM}
        companies={companies}
      />
    </main>
  );
}
