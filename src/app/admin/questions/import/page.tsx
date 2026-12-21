import type { Metadata } from "next";
import Link from "next/link";

import { requireAdmin } from "@/auth";
import { ImportForm } from "@/components/admin/import-form";
import { MAIN_CONTENT_ID } from "@/components/layout/skip-link";
import { ADMIN_EXPORT_PATH, ADMIN_IMPORT_PATH, ADMIN_QUESTIONS_PATH } from "@/lib/admin/paths";

import { importQuestionsAction } from "../actions";

export const metadata: Metadata = { title: "Import questions" };

export default async function ImportQuestionsPage() {
  await requireAdmin(ADMIN_IMPORT_PATH);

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
      <header className="flex flex-col gap-2">
        <h1 className="text-3xl font-bold tracking-tight">Import questions</h1>
        <p className="text-muted">
          Upload a file made by{" "}
          <a href={ADMIN_EXPORT_PATH} download className="underline">
            Export JSON
          </a>{" "}
          (or written by hand in the same format). You see what it would do before anything is
          written. Questions are matched by slug: new ones are created, changed ones get a new
          version, identical ones are left alone. A question&apos;s category cannot change.
        </p>
      </header>
      <ImportForm action={importQuestionsAction} />
    </main>
  );
}
