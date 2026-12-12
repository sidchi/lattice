/** Practice routes. `/practice` is protected by middleware (see src/lib/auth/paths.ts). */
export const PRACTICE_PATH = "/practice";

export function practiceHref(sessionId: string): string {
  return `${PRACTICE_PATH}/${encodeURIComponent(sessionId)}`;
}

/** User-facing messages for errors the start action reports via `?error=`. */
export const startErrorMessages: Record<string, string> = {
  invalid: "That selection wasn't valid. Pick a category, difficulty and number of questions.",
  no_questions: "No questions match that selection. Try widening the filters.",
  nothing_due: "Nothing is due for review right now. Check back when the next question comes due.",
};

export function startErrorMessage(code: string | string[] | undefined): string | null {
  const key = Array.isArray(code) ? code[0] : code;
  return key && Object.hasOwn(startErrorMessages, key) ? startErrorMessages[key]! : null;
}

/** Messages for the feedback outcome the feedback action reports via `?feedback=`. */
export const feedbackStatusMessages: Record<string, string> = {
  not_submitted: "Feedback is available once the session is submitted.",
  rate_limited: "You've used your feedback budget for now.",
};

export type FeedbackStatusCode = "not_submitted" | "rate_limited";

/** The review URL carrying a feedback outcome (and, when rate limited, when to retry). */
export function feedbackStatusHref(
  sessionId: string,
  code: FeedbackStatusCode,
  { retryAt }: { retryAt?: Date } = {},
): string {
  const query = new URLSearchParams({ feedback: code });
  if (retryAt) query.set("retryAt", retryAt.toISOString());
  return `${practiceHref(sessionId)}?${query.toString()}`;
}

/** "in about 7 minutes": relative, so it reads right in every time zone without client JS. */
export function formatRetryIn(ms: number): string {
  if (ms < 60_000) return "in less than a minute";
  const minutes = Math.ceil(ms / 60_000);
  if (minutes < 90) return `in about ${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.round(minutes / 60);
  return `in about ${hours} hours`;
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * The message for a `?feedback=` code, or `null` for none or an unknown code. For
 * `rate_limited`, `retryAt` (from the same URL) adds when to try again. The URL is
 * user-editable, so a missing or unparseable time falls back to a generic hint; the
 * server enforces the budget either way.
 */
export function feedbackStatusMessage(
  code: string | string[] | undefined,
  { retryAt, now = new Date() }: { retryAt?: string | string[]; now?: Date } = {},
): string | null {
  const key = first(code);
  if (!key || !Object.hasOwn(feedbackStatusMessages, key)) return null;
  const message = feedbackStatusMessages[key]!;
  if (key !== "rate_limited") return message;

  const at = Date.parse(first(retryAt) ?? "");
  if (Number.isNaN(at)) return `${message} Try again in a few minutes.`;
  const wait = at - now.getTime();
  return wait <= 0
    ? `${message} You can try again now.`
    : `${message} Try again ${formatRetryIn(wait)}.`;
}
