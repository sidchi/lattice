import type { Metadata } from "next";
import Link from "next/link";

import { requireUser } from "@/auth";
import { DemoBanner } from "@/components/auth/demo-banner";
import { SignOutButton } from "@/components/auth/auth-buttons";
import { ReviewQueue } from "@/components/review/review-queue";
import { MAIN_CONTENT_ID } from "@/components/layout/skip-link";
import { ACCOUNT_PATH } from "@/lib/account/paths";
import { ADMIN_QUESTIONS_PATH } from "@/lib/admin/paths";
import { isAdminUser } from "@/lib/admin/roles";
import { getPrisma } from "@/lib/db";
import { MAX_SCORE } from "@/lib/feedback/rubric";
import { HISTORY_PATH } from "@/lib/history/paths";
import { formatScore } from "@/lib/history/progress";
import { getProgressSummary } from "@/lib/history/service";
import { getReviewSummary } from "@/lib/review/service";

export const metadata: Metadata = { title: "Dashboard" };

export default async function DashboardPage() {
  const user = await requireUser("/dashboard");
  const displayName = user.name ?? user.email;
  const prisma = getPrisma();
  const now = new Date();
  const [progress, review, admin] = await Promise.all([
    getProgressSummary(prisma, user.id),
    getReviewSummary(prisma, user.id, { now }),
    isAdminUser(prisma, user.id),
  ]);
  const focus = progress.weakAreas[0];

  return (
    <main
      id={MAIN_CONTENT_ID}
      tabIndex={-1}
      className="mx-auto flex max-w-3xl flex-col gap-8 px-4 py-16 focus:outline-none sm:px-6"
    >
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Welcome, {displayName}</h1>
          <p className="text-muted mt-1 text-sm">
            {user.demoExpiresAt ? "Demo account" : `Signed in as ${user.email}`}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <Link
            href={ACCOUNT_PATH}
            className="text-muted text-sm underline-offset-4 hover:underline"
          >
            Account & data
          </Link>
          <SignOutButton />
        </div>
      </header>
      <DemoBanner expiresAt={user.demoExpiresAt} />
      <div className="flex flex-wrap gap-3">
        <Link
          href="/practice"
          className="bg-accent text-background rounded-md px-4 py-2 text-sm font-semibold"
        >
          Start practicing
        </Link>
        <Link
          href="/questions"
          className="border-border rounded-md border px-4 py-2 text-sm font-medium"
        >
          Browse the question bank
        </Link>
        {admin ? (
          <Link
            href={ADMIN_QUESTIONS_PATH}
            className="border-border rounded-md border px-4 py-2 text-sm font-medium"
          >
            Manage questions
          </Link>
        ) : null}
      </div>
      <ReviewQueue summary={review} now={now} />
      {progress.sessionsCompleted > 0 ? (
        <section aria-labelledby="progress-heading" className="flex flex-col gap-3">
          <div className="flex items-baseline justify-between gap-4">
            <h2 id="progress-heading" className="text-xl font-semibold">
              Your progress
            </h2>
            <Link
              href={HISTORY_PATH}
              className="text-accent text-sm underline-offset-4 hover:underline"
            >
              History & progress →
            </Link>
          </div>
          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="border-border rounded-lg border p-4">
              <dt className="text-muted text-xs">Sessions completed</dt>
              <dd className="mt-1 text-2xl font-semibold tabular-nums">
                {progress.sessionsCompleted}
              </dd>
            </div>
            <div className="border-border rounded-lg border p-4">
              <dt className="text-muted text-xs">Average score</dt>
              <dd className="mt-1 text-2xl font-semibold tabular-nums">
                {progress.averageScore === null
                  ? "—"
                  : `${formatScore(progress.averageScore)} / ${MAX_SCORE}`}
              </dd>
            </div>
            <div className="border-border rounded-lg border p-4">
              <dt className="text-muted text-xs">Focus area</dt>
              <dd className="mt-1 text-lg font-semibold">{focus ? focus.label : "—"}</dd>
            </div>
          </dl>
        </section>
      ) : null}
    </main>
  );
}
