import Link from "next/link";

import { startPracticeAction } from "@/app/practice/actions";
import { MAX_QUESTIONS } from "@/lib/practice/limits";
import { categoryLabel, difficultyLabel } from "@/lib/questions/filters";
import { formatComesDue, formatOverdue } from "@/lib/review/format";
import type { ReviewSummary } from "@/lib/review/service";

/**
 * "Due for review" on the dashboard: the questions the scheduler wants the user to practice
 * again, most overdue first, with one button that starts a session from them. Renders nothing
 * until the user has a scored answer, so a new account's dashboard stays uncluttered.
 */
export function ReviewQueue({ summary, now }: { summary: ReviewSummary; now: Date }) {
  if (summary.tracked === 0) return null;

  const count = Math.min(summary.dueCount, MAX_QUESTIONS);
  const hidden = summary.dueCount - summary.due.length;

  return (
    <section id="review" aria-labelledby="review-heading" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-4">
        <h2 id="review-heading" className="text-xl font-semibold">
          Due for review
        </h2>
        <span className="text-muted text-sm">
          {summary.dueCount === 0
            ? "All caught up"
            : `${summary.dueCount} ${summary.dueCount === 1 ? "question" : "questions"} due`}
        </span>
      </div>

      {summary.dueCount === 0 ? (
        <p className="text-muted text-sm">
          Nothing is due right now
          {summary.nextDueAt
            ? `; the next question comes due ${formatComesDue(summary.nextDueAt, now)}`
            : ""}
          . Questions you scored well on come back after longer and longer gaps.
        </p>
      ) : (
        <>
          <ul className="divide-border border-border divide-y rounded-lg border">
            {summary.due.map((item) => (
              <li key={item.slug} className="flex flex-wrap items-center justify-between gap-2 p-4">
                <div className="flex flex-col gap-1">
                  <Link
                    href={`/questions/${item.slug}`}
                    className="font-medium underline-offset-4 hover:underline"
                  >
                    {item.title}
                  </Link>
                  <span className="text-muted text-xs">
                    {formatOverdue(item.dueAt, now)} · last score {item.lastScore}/5
                    {item.lapses > 0 ? ` · missed ${item.lapses}×` : ""}
                  </span>
                </div>
                <span className="text-muted text-xs">
                  {categoryLabel(item.category)} · {difficultyLabel(item.difficulty)}
                </span>
              </li>
            ))}
          </ul>
          {hidden > 0 ? (
            <p className="text-muted text-sm">and {hidden} more, starting with the most overdue.</p>
          ) : null}
          <form action={startPracticeAction}>
            <input type="hidden" name="mode" value="review" />
            <input type="hidden" name="count" value={count} />
            <button
              type="submit"
              className="bg-accent text-background rounded-md px-4 py-2 text-sm font-semibold"
            >
              Review {count} {count === 1 ? "question" : "questions"}
            </button>
          </form>
        </>
      )}
    </section>
  );
}
