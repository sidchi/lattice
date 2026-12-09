import type { PrismaClient } from "@/generated/prisma/client";
import { FeedbackJobStatus, PracticeSessionStatus } from "@/generated/prisma/enums";
import { isUniqueViolation } from "@/lib/db-errors";
import { getSession, type PracticeAnswerView } from "@/lib/practice/service";

import { consumeFeedbackBudget, refundFeedbackBudget } from "./budget";
import { needsModel } from "./service";
import type { BucketPolicy } from "./token-bucket";

/**
 * Asynchronous feedback, request side (roadmap item 13): enqueue a job per answer and report
 * progress. The worker side, which claims jobs and calls the evaluator, is
 * src/lib/feedback/worker.ts.
 *
 * - **Requests never wait on the model.** Enqueueing is a few small writes; the evaluation
 *   happens after the response, in a worker.
 * - **One job row per answer.** Enqueueing creates the row or resets a finished one
 *   (`SUCCEEDED`, `DEAD`) to `QUEUED`. An active job (`QUEUED`, `RUNNING`) is left alone and
 *   reported as `in_progress`, so two tabs asking at once produce one evaluation. Creating
 *   relies on the unique `answerId`, resetting on a conditional update, so exactly one racer
 *   wins either way, on SQLite and Postgres alike.
 * - **Metered at enqueue.** The user's budget is charged for the answers this request will
 *   queue, before anything is queued; a refusal queues nothing. Retries of a failed job are
 *   free: the user asked once. If an answer is lost to a racing request between the charge
 *   and the enqueue, its token is given back, since no work was started for it.
 */

export type EnqueueOutcome = {
  answerId: string;
  /**
   * `queued`: this request queued it. `skipped`: it already has feedback. `in_progress`: a
   * job for it is already queued or running.
   */
  status: "queued" | "skipped" | "in_progress";
};

export type EnqueueResult =
  | { ok: true; value: EnqueueOutcome[] }
  | { ok: false; error: "not_found" | "not_submitted" }
  | { ok: false; error: "rate_limited"; retryAt: Date };

export type EnqueueOptions = {
  /** Replace existing feedback instead of skipping answers that have it. */
  regenerate?: boolean;
  now?: Date;
  /**
   * Token bucket that meters evaluations for this user; `null` (the default) means
   * unmetered. The server action always passes the configured policy.
   */
  budget?: BucketPolicy | null;
};

const ACTIVE = [FeedbackJobStatus.QUEUED, FeedbackJobStatus.RUNNING];
const FINISHED = [FeedbackJobStatus.SUCCEEDED, FeedbackJobStatus.DEAD];

/**
 * Makes `answerId`'s job `QUEUED` and due now, unless one is already active. Returns false
 * when another request's job is active (or won the race to create or reset it).
 */
async function activateJob(
  prisma: PrismaClient,
  answerId: string,
  { regenerate, now }: { regenerate: boolean; now: Date },
): Promise<boolean> {
  const fresh = {
    status: FeedbackJobStatus.QUEUED,
    regenerate,
    attempts: 0,
    runAt: now,
    lockedBy: null,
    lockedUntil: null,
    lastError: null,
    enqueuedAt: now,
    finishedAt: null,
  };
  try {
    await prisma.feedbackJob.create({ data: { answerId, ...fresh } });
    return true;
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
  }
  const { count } = await prisma.feedbackJob.updateMany({
    where: { answerId, status: { in: FINISHED } },
    data: fresh,
  });
  return count === 1;
}

/**
 * Queues feedback for every answer in a submitted session that doesn't have it yet, or for
 * every answer when `regenerate` is set. Loading goes through the practice service, so
 * ownership checks and lazy expiry apply exactly as they do for the page.
 *
 * Order: find what needs work, charge the budget for it, then enqueue, refunding any answer
 * a racing request enqueued first. Charging before enqueueing means a worker can never pick
 * up a job nobody paid for.
 */
export async function enqueueSessionFeedback(
  prisma: PrismaClient,
  userId: string,
  sessionId: string,
  { regenerate = false, now = new Date(), budget = null }: EnqueueOptions = {},
): Promise<EnqueueResult> {
  const session = await getSession(prisma, userId, sessionId, { now });
  if (!session.ok) return { ok: false, error: "not_found" };
  if (session.value.status !== PracticeSessionStatus.SUBMITTED) {
    return { ok: false, error: "not_submitted" };
  }

  const answers = session.value.answers;
  const ids = answers.map((answer) => answer.id);
  const [withFeedback, activeJobs] = await Promise.all([
    regenerate
      ? Promise.resolve([])
      : prisma.feedback.findMany({ where: { answerId: { in: ids } }, select: { answerId: true } }),
    prisma.feedbackJob.findMany({
      where: { answerId: { in: ids }, status: { in: ACTIVE } },
      select: { answerId: true },
    }),
  ]);
  const done = new Set(withFeedback.map((row) => row.answerId));
  const busy = new Set(activeJobs.map((row) => row.answerId));
  const outcomes = new Map<string, EnqueueOutcome["status"]>();

  const work: PracticeAnswerView[] = [];
  for (const answer of answers) {
    if (done.has(answer.id)) outcomes.set(answer.id, "skipped");
    else if (busy.has(answer.id)) outcomes.set(answer.id, "in_progress");
    else work.push(answer);
  }

  const cost = work.filter(needsModel).length;
  if (budget && cost > 0) {
    const decision = await consumeFeedbackBudget(prisma, userId, cost, budget, { now });
    if (!decision.ok) return { ok: false, error: "rate_limited", retryAt: decision.retryAt };
  }

  let unused = 0;
  for (const answer of work) {
    const queued = await activateJob(prisma, answer.id, { regenerate, now });
    outcomes.set(answer.id, queued ? "queued" : "in_progress");
    if (!queued && needsModel(answer)) unused += 1;
  }
  if (budget && unused > 0) await refundFeedbackBudget(prisma, userId, unused, budget, { now });

  return {
    ok: true,
    value: answers.map((answer) => ({ answerId: answer.id, status: outcomes.get(answer.id)! })),
  };
}

/**
 * Where one answer's feedback stands, as the review page shows it:
 *
 * - `none`: no feedback and nothing queued.
 * - `queued`, `running`: a job is waiting or in flight (for new feedback or a regenerate).
 * - `retrying`: the last attempt failed and another is scheduled.
 * - `failed`: every attempt of the last job failed (dead-lettered); asking again starts over.
 *   After a failed regenerate the previous feedback is still there.
 * - `done`: feedback is stored and nothing is pending.
 */
export type AnswerFeedbackState = "none" | "queued" | "running" | "retrying" | "failed" | "done";

export type AnswerFeedbackProgress = {
  answerId: string;
  state: AnswerFeedbackState;
  /** Attempts started by the current or last job (0 when there is none). */
  attempts: number;
  /** For `retrying`: when the next attempt is due. */
  nextAttemptAt: Date | null;
};

export type FeedbackProgress = {
  /** Answers with a job queued, running or waiting to retry. */
  pending: number;
  answers: AnswerFeedbackProgress[];
};

function stateOf(
  hasFeedback: boolean,
  job: { status: FeedbackJobStatus; attempts: number } | null,
): AnswerFeedbackState {
  switch (job?.status) {
    case FeedbackJobStatus.QUEUED:
      return job.attempts > 0 ? "retrying" : "queued";
    case FeedbackJobStatus.RUNNING:
      return "running";
    case FeedbackJobStatus.DEAD:
      // Also for a failed regenerate: the previous feedback is still stored and shown.
      return "failed";
    default:
      return hasFeedback ? "done" : "none";
  }
}

export function isPending(state: AnswerFeedbackState): boolean {
  return state === "queued" || state === "running" || state === "retrying";
}

/**
 * Feedback progress for each answer of a session, in question order, or `null` when the
 * session doesn't exist or belongs to someone else. One query; cheap enough to poll.
 */
export async function getFeedbackProgress(
  prisma: PrismaClient,
  userId: string,
  sessionId: string,
): Promise<FeedbackProgress | null> {
  const session = await prisma.practiceSession.findFirst({
    where: { id: sessionId, userId },
    select: {
      answers: {
        orderBy: { position: "asc" },
        select: {
          id: true,
          feedback: { select: { id: true } },
          feedbackJob: { select: { status: true, attempts: true, runAt: true } },
        },
      },
    },
  });
  if (!session) return null;

  const answers = session.answers.map((answer): AnswerFeedbackProgress => {
    const job = answer.feedbackJob;
    const state = stateOf(answer.feedback !== null, job);
    return {
      answerId: answer.id,
      state,
      attempts: job?.attempts ?? 0,
      nextAttemptAt: state === "retrying" ? job!.runAt : null,
    };
  });
  return { pending: answers.filter((answer) => isPending(answer.state)).length, answers };
}
