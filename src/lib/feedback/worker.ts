import { randomUUID } from "node:crypto";

import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { FeedbackJobStatus } from "@/generated/prisma/enums";

import { contentSelect, pinQuestions } from "@/lib/questions/versions";
import { logger } from "@/lib/observability/logger";
import { withSpan } from "@/lib/observability/tracing";

import type { AnswerEvaluator } from "./evaluator";
import { EVALUATION_TIMEOUT_MS, evaluateAndStore, type StoredEvaluation } from "./service";
import { isSampled, runShadowEvaluation, type Shadow } from "./shadow";

/**
 * Asynchronous feedback, worker side (roadmap item 13): claim due jobs, evaluate, and record
 * the outcome. Jobs are enqueued by src/lib/feedback/jobs.ts.
 *
 * The queue is the `FeedbackJob` table; there is no broker. Any number of workers can run at
 * once (an on-demand run per request, the cron sweep, a poll from the review page), because
 * every state change is a conditional update that exactly one of them can win:
 *
 * - **Claim:** `QUEUED` and due, or `RUNNING` with a lapsed lock (its worker died), becomes
 *   `RUNNING` with this worker's id and a lock that outlives the evaluation timeout. The
 *   claim also counts the attempt, so a job whose worker keeps dying still runs out of tries.
 * - **Finish:** only while this worker still holds the lock. If the lock lapsed and another
 *   worker took over, this one's late result is dropped (the unique `Feedback.answerId` has
 *   already kept the data consistent).
 * - **Fail:** back to `QUEUED` with a backoff delay in `runAt`, or `DEAD` (dead-lettered) once
 *   {@link MAX_ATTEMPTS} attempts have failed. Dead jobs keep `lastError` for operators;
 *   users see a generic message and can ask again, which starts a fresh job.
 * - **Shadow:** sampled evaluations are then repeated with a candidate evaluator (see
 *   ./shadow.ts). Those run after every live job of the run has settled, so a candidate can
 *   neither delay a user's feedback within the run nor fail their job.
 */

const log = logger.child({ component: "feedback.worker" });

/** Attempts per job before it is dead-lettered. The evaluator also retries internally. */
export const MAX_ATTEMPTS = 4;

/**
 * How long a claim lasts. Longer than the per-answer evaluation budget, so a live worker never
 * loses its job mid-evaluation; short enough that a crashed worker's job resumes soon.
 */
export const JOB_LOCK_MS = EVALUATION_TIMEOUT_MS + 30_000;

/** Delay before the first retry; each later one is four times longer, up to the cap. */
export const RETRY_BASE_MS = 15_000;
export const RETRY_MAX_MS = 10 * 60_000;

/** Stored `lastError` is truncated to this many characters. */
const MAX_ERROR_LENGTH = 500;

/**
 * Backoff before the next attempt, after `failedAttempts` failures (1-based): exponential,
 * capped, with "equal jitter" (between half and all of the step), so jobs that failed
 * together during a provider outage don't all retry in the same instant, while every retry
 * still waits at least half its step. With the defaults: ~15 s, ~1 min, ~4 min.
 */
export function retryDelayMs(failedAttempts: number, random: () => number = Math.random): number {
  const step = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 4 ** Math.max(0, failedAttempts - 1));
  return Math.round(step / 2 + random() * (step / 2));
}

export type WorkerOptions = {
  /** Picks the evaluator for the answer's owner (demo accounts never reach a paid model). */
  evaluatorFor: (user: { demoExpiresAt: Date | null }) => AnswerEvaluator;
  /** The candidate to shadow for this answer's owner, if any. */
  shadowFor?: (user: { demoExpiresAt: Date | null }) => Shadow | null;
  /** Only run this session's jobs (the on-demand run after a request). */
  sessionId?: string;
  /** Most jobs to claim in this run. */
  maxJobs?: number;
  /** Jobs evaluated at once. */
  concurrency?: number;
  /** Stop claiming new jobs after this long; jobs already claimed still finish. */
  timeBudgetMs?: number;
  clock?: () => Date;
  random?: () => number;
  workerId?: string;
};

export type WorkerSummary = {
  /** Jobs this run claimed. */
  claimed: number;
  succeeded: number;
  /** Failed and scheduled for another attempt. */
  retried: number;
  /** Dead-lettered, including abandoned jobs that had no attempts left. */
  dead: number;
};

type ClaimedJob = { id: string; answerId: string; attempts: number; regenerate: boolean };

/** Due now: queued and past `runAt`, or running under a lapsed lock with attempts left. */
function dueWhere(now: Date, sessionId?: string): Prisma.FeedbackJobWhereInput {
  return {
    ...(sessionId && { answer: { sessionId } }),
    OR: [
      { status: FeedbackJobStatus.QUEUED, runAt: { lte: now } },
      {
        status: FeedbackJobStatus.RUNNING,
        lockedUntil: { lte: now },
        attempts: { lt: MAX_ATTEMPTS },
      },
    ],
  };
}

function errorMessage(error: unknown): string {
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return text.slice(0, MAX_ERROR_LENGTH);
}

/**
 * Dead-letters running jobs whose worker died on their last allowed attempt. Without this
 * they would sit in `RUNNING` forever: the claim filter skips them because no attempts are
 * left.
 */
async function buryAbandoned(prisma: PrismaClient, now: Date, sessionId?: string) {
  const { count } = await prisma.feedbackJob.updateMany({
    where: {
      ...(sessionId && { answer: { sessionId } }),
      status: FeedbackJobStatus.RUNNING,
      lockedUntil: { lte: now },
      attempts: { gte: MAX_ATTEMPTS },
    },
    data: {
      status: FeedbackJobStatus.DEAD,
      lockedBy: null,
      lockedUntil: null,
      finishedAt: now,
      lastError: "Worker stopped before the last attempt finished",
    },
  });
  return count;
}

async function claim(
  prisma: PrismaClient,
  jobId: string,
  workerId: string,
  now: Date,
): Promise<ClaimedJob | null> {
  const { count } = await prisma.feedbackJob.updateMany({
    where: { id: jobId, ...dueWhere(now) },
    data: {
      status: FeedbackJobStatus.RUNNING,
      lockedBy: workerId,
      lockedUntil: new Date(now.getTime() + JOB_LOCK_MS),
      attempts: { increment: 1 },
    },
  });
  if (count !== 1) return null;
  return prisma.feedbackJob.findUnique({
    where: { id: jobId },
    select: { id: true, answerId: true, attempts: true, regenerate: true },
  });
}

/** Applies `data` to a job only while `workerId` still holds it. */
async function settle(
  prisma: PrismaClient,
  job: ClaimedJob,
  workerId: string,
  data: Prisma.FeedbackJobUpdateManyMutationInput,
): Promise<boolean> {
  const { count } = await prisma.feedbackJob.updateMany({
    where: { id: job.id, status: FeedbackJobStatus.RUNNING, lockedBy: workerId },
    data: { ...data, lockedBy: null, lockedUntil: null },
  });
  if (count !== 1) {
    log.warn("Feedback job was taken over before it finished; result dropped", { jobId: job.id });
  }
  return count === 1;
}

function processJob(
  prisma: PrismaClient,
  job: ClaimedJob,
  context: JobContext,
): Promise<JobOutcome> {
  return withSpan(
    "feedback.job",
    {
      "lattice.job_id": job.id,
      "lattice.answer_id": job.answerId,
      "lattice.job.attempt": job.attempts,
      "lattice.job.regenerate": job.regenerate,
    },
    async (span) => {
      const outcome = await runJob(prisma, job, context);
      span.setAttribute("lattice.job.outcome", outcome);
      log.info("Feedback job finished", { jobId: job.id, attempt: job.attempts, outcome });
      return outcome;
    },
  );
}

type JobContext = Required<Pick<WorkerOptions, "evaluatorFor" | "workerId" | "clock" | "random">> &
  Pick<WorkerOptions, "shadowFor"> & {
    /** Shadow runs owed by this run, started once the live jobs are done. */
    shadowRuns: (() => Promise<void>)[];
  };
type JobOutcome = "succeeded" | "retried" | "dead" | "lost";

async function runJob(
  prisma: PrismaClient,
  job: ClaimedJob,
  { evaluatorFor, shadowFor, shadowRuns, workerId, clock, random }: JobContext,
): Promise<JobOutcome> {
  const found = await prisma.answer.findUnique({
    where: { id: job.answerId },
    select: {
      id: true,
      content: true,
      timeSpentSec: true,
      runEvidence: true,
      questionId: true,
      questionVersion: true,
      question: { select: { version: true, category: true, ...contentSelect } },
      session: { select: { user: { select: { demoExpiresAt: true } } } },
    },
  });
  // The answer (and, by cascade, this job) was deleted meanwhile, e.g. a demo account purge.
  if (!found) return "lost";
  // Grade against the prompt the candidate was asked, not the question as edited since.
  const [answer] = await pinQuestions(prisma, [found]);
  if (!answer) return "lost";

  let stored: StoredEvaluation | undefined;
  try {
    await evaluateAndStore(prisma, answer, evaluatorFor(answer.session.user), {
      replace: job.regenerate,
      onStored: (evaluation) => (stored = evaluation),
    });
    const settled = await settle(prisma, job, workerId, {
      status: FeedbackJobStatus.SUCCEEDED,
      finishedAt: clock(),
    });
    if (!settled) return "lost";
    const shadow = shadowFor?.(answer.session.user);
    const live = stored;
    if (shadow && live && isSampled(live.answerId, shadow)) {
      shadowRuns.push(() => runShadowEvaluation(prisma, live, shadow));
    }
    return "succeeded";
  } catch (error) {
    const now = clock();
    const dead = job.attempts >= MAX_ATTEMPTS;
    log.error(dead ? "Feedback job dead-lettered" : "Feedback job attempt failed; will retry", {
      jobId: job.id,
      answerId: job.answerId,
      attempt: job.attempts,
      maxAttempts: MAX_ATTEMPTS,
      error,
    });
    const settled = await settle(
      prisma,
      job,
      workerId,
      dead
        ? { status: FeedbackJobStatus.DEAD, finishedAt: now, lastError: errorMessage(error) }
        : {
            status: FeedbackJobStatus.QUEUED,
            runAt: new Date(now.getTime() + retryDelayMs(job.attempts, random)),
            lastError: errorMessage(error),
          },
    );
    if (!settled) return "lost";
    return dead ? "dead" : "retried";
  }
}

/**
 * Drains due feedback jobs: claims up to `concurrency` at a time, evaluates them, records
 * each outcome, and repeats until nothing is due, `maxJobs` have been claimed or the time
 * budget is spent. Safe to run concurrently with other workers. Never throws for a failed
 * evaluation; that is recorded on the job.
 */
export async function runFeedbackJobs(
  prisma: PrismaClient,
  {
    evaluatorFor,
    shadowFor,
    sessionId,
    maxJobs = 25,
    concurrency = 3,
    timeBudgetMs = 45_000,
    clock = () => new Date(),
    random = Math.random,
    workerId = randomUUID(),
  }: WorkerOptions,
): Promise<WorkerSummary> {
  const started = clock().getTime();
  const summary: WorkerSummary = {
    claimed: 0,
    succeeded: 0,
    retried: 0,
    dead: await buryAbandoned(prisma, clock(), sessionId),
  };
  const shadowRuns: JobContext["shadowRuns"] = [];
  const context = { evaluatorFor, shadowFor, shadowRuns, workerId, clock, random };

  while (summary.claimed < maxJobs && clock().getTime() - started < timeBudgetMs) {
    const now = clock();
    const due = await prisma.feedbackJob.findMany({
      where: dueWhere(now, sessionId),
      orderBy: { runAt: "asc" },
      take: Math.min(concurrency, maxJobs - summary.claimed),
      select: { id: true },
    });
    if (due.length === 0) break;

    // Losing a claim means another worker has the job; the next scan won't see it as due.
    const claimed = (
      await Promise.all(due.map((job) => claim(prisma, job.id, workerId, now)))
    ).filter((job): job is ClaimedJob => job !== null);
    summary.claimed += claimed.length;

    const outcomes = await Promise.all(claimed.map((job) => processJob(prisma, job, context)));
    for (const outcome of outcomes) if (outcome !== "lost") summary[outcome] += 1;
  }
  for (let next = 0; next < shadowRuns.length; next += concurrency) {
    await Promise.all(shadowRuns.slice(next, next + concurrency).map((run) => run()));
  }
  return summary;
}
