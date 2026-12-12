const DAY_MS = 86_400_000;

function days(count: number): string {
  return `${count} day${count === 1 ? "" : "s"}`;
}

/** How overdue a due question is: "due today", "1 day overdue", "5 days overdue". */
export function formatOverdue(dueAt: Date, now: Date): string {
  const elapsed = Math.floor((now.getTime() - dueAt.getTime()) / DAY_MS);
  return elapsed < 1 ? "due today" : `${days(elapsed)} overdue`;
}

/** When the next question comes due, relative to now: "later today", "tomorrow", "in 4 days". */
export function formatComesDue(dueAt: Date, now: Date): string {
  const wait = dueAt.getTime() - now.getTime();
  if (wait < DAY_MS) return "later today";
  const count = Math.round(wait / DAY_MS);
  return count <= 1 ? "tomorrow" : `in ${days(count)}`;
}
