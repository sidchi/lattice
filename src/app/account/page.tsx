import type { Metadata } from "next";
import Link from "next/link";

import { requireUser } from "@/auth";
import { DeleteAccountForm } from "@/components/account/delete-account-form";
import { MAIN_CONTENT_ID } from "@/components/layout/skip-link";
import { ACCOUNT_EXPORT_PATH } from "@/lib/account/paths";
import { getPrisma } from "@/lib/db";

import { deleteAccountAction } from "./actions";

export const metadata: Metadata = { title: "Account & data" };

export default async function AccountPage() {
  const user = await requireUser("/account");
  const prisma = getPrisma();
  const [sessions, answers, reviewCards] = await Promise.all([
    prisma.practiceSession.count({ where: { userId: user.id } }),
    prisma.answer.count({ where: { session: { userId: user.id } } }),
    prisma.reviewCard.count({ where: { userId: user.id } }),
  ]);

  return (
    <main
      id={MAIN_CONTENT_ID}
      tabIndex={-1}
      className="mx-auto flex max-w-3xl flex-col gap-10 px-4 py-16 focus:outline-none sm:px-6"
    >
      <header className="flex flex-col gap-1">
        <Link href="/dashboard" className="text-accent text-sm underline-offset-4 hover:underline">
          ← Dashboard
        </Link>
        <h1 className="text-3xl font-bold tracking-tight">Account & data</h1>
        <p className="text-muted text-sm">
          {user.demoExpiresAt ? "Demo account" : `Signed in as ${user.email}`}
        </p>
      </header>

      <section aria-labelledby="stored-heading" className="flex flex-col gap-3">
        <h2 id="stored-heading" className="text-xl font-semibold">
          What we store
        </h2>
        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="border-border rounded-lg border p-4">
            <dt className="text-muted text-xs">Practice sessions</dt>
            <dd className="mt-1 text-2xl font-semibold tabular-nums">{sessions}</dd>
          </div>
          <div className="border-border rounded-lg border p-4">
            <dt className="text-muted text-xs">Answers</dt>
            <dd className="mt-1 text-2xl font-semibold tabular-nums">{answers}</dd>
          </div>
          <div className="border-border rounded-lg border p-4">
            <dt className="text-muted text-xs">Review cards</dt>
            <dd className="mt-1 text-2xl font-semibold tabular-nums">{reviewCards}</dd>
          </div>
        </dl>
        <p className="text-muted text-sm">
          Plus your profile (email, name, picture) from Google. Feedback on each answer is stored
          with the answer.
        </p>
      </section>

      <section aria-labelledby="export-heading" className="flex flex-col gap-3">
        <h2 id="export-heading" className="text-xl font-semibold">
          Download your data
        </h2>
        <p className="text-sm">
          A JSON file with your profile, every session and answer, the feedback and scores you
          received, and your review cards. Each answer includes the question as it was worded when
          you answered it.
        </p>
        <div>
          {/* A plain link, not a client fetch: the browser downloads the attachment itself. */}
          <a
            href={ACCOUNT_EXPORT_PATH}
            download
            className="bg-accent text-background inline-block rounded-md px-4 py-2 text-sm font-semibold"
          >
            Download JSON
          </a>
        </div>
      </section>

      <section aria-labelledby="delete-heading" className="flex flex-col gap-3">
        <h2 id="delete-heading" className="text-xl font-semibold">
          Delete your account
        </h2>
        <p className="text-sm">
          This permanently deletes your profile, all{" "}
          {sessions === 1 ? "1 session" : `${sessions} sessions`} and their answers and feedback,
          and your review cards. It cannot be undone, and there is no grace period. Download your
          data first if you want a copy. Signing in again later creates a new, empty account.
        </p>
        <DeleteAccountForm action={deleteAccountAction} />
      </section>
    </main>
  );
}
