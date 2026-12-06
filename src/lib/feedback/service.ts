import { randomUUID } from "node:crypto";

import type { PrismaClient } from "@/generated/prisma/client";
import { PracticeSessionStatus } from "@/generated/prisma/enums";
import { isUniqueViolation } from "@/lib/db-errors";
import { getSession, type PracticeAnswerView } from "@/lib/practice/service";

import { consumeFeedbackBudget } from "./budget";
import type { AnswerEvaluator, Evaluation } from "./evaluator";
import { acquireLease, releaseLease } from "./lease";
import { dimensionLabel, MIN_SCORE, overallScore, rubricFor } from "./rubric";
import type { BucketPolicy } from "./token-bucket";

/**
 * Answer feedback: run an evaluator over a submitted session's answers and store the result.
 *
 * - **Only submitted sessions.** Feedback on a live session would leak a grade mid-interview.
 *   Loading goes through the practice service, so ownership checks and lazy expiry apply.
 * - **Idempotent by default.** Answers that already have feedback are skipped, so a double
 *   click or a retried request does not pay for a second model call. `regenerate` replaces
 *   existing feedback explicitly.
 * - **Partial success.** Each answer is evaluated independently; one provider failure does
 *   not throw away the others, and the user can retry just the failed ones.
 * - **One model call per answer at a time.** Each answer is leased (src/lib/feedback/lease.ts)
 *   before it is evaluated. A request that finds an answer leased by another reports it as
 *   `in_progress` instead of paying for a duplicate call. `Feedback.answerId` stays unique
 *   as the backstop: if two inserts still race, the loser is reported as `skipped`.
 * - **Metered.** With a budget policy, every evaluation that reaches the evaluator costs one
 *   token from the user's bucket (src/lib/feedback/budget.ts), charged up front for the
 *   whole request. If the bucket is short, nothing is evaluated and the caller learns when to
 *   retry. Skipped, leased-elsewhere and empty answers are free.
 * - **Empty answers cost nothing.** They get a fixed minimum score without calling the model.
 */

export const EMPTY_ANSWER_EVALUATOR_ID = "empty-answer";

/** Per-answer time budget for one evaluation, including the evaluator's own retries. */
export const EVALUATION_TIMEOUT_MS = 90_000;

export type FeedbackError = "not_found" | "not_submitted" | "rate_limited";

export type AnswerFeedbackOutcome =
  | { answerId: string; status: "created" }
  | { answerId: string; status: "skipped" }
  /** Another request holds this answer's lease and is evaluating it right now. */
  | { answerId: string; status: "in_progress" }
  | { answerId: string; status: "failed"; message: string };

export type FeedbackResult =
  | { ok: true; value: AnswerFeedbackOutcome[] }
  | { ok: false; error: "not_found" | "not_submitted" }
  | { ok: false; error: "rate_limited"; retryAt: Date };

export type GenerateFeedbackOptions = {
  /** Replace existing feedback instead of skipping answers that have it. */
  regenerate?: boolean;
  now?: Date;
  /**
   * Token bucket that meters evaluations for this user; `null` (the default) means
   * unmetered. The server action always passes the configured policy.
   */
  budget?: BucketPolicy | null;
};

export type FeedbackView = {
  overallScore: number;
  summary: string;
  evaluator: string;
  rubricVersion: number;
  createdAt: Date;
  scores: { dimension: string; label: string; score: number; comment: string | null }[];
};

function emptyAnswerEvaluation(answer: PracticeAnswerView): Evaluation {
  return {
    summary:
      "No answer was written, so there is nothing to evaluate. Even a partial outline earns credit in a real interview.",
    scores: rubricFor(answer.question.category).dimensions.map((dimension) => ({
      dimension: dimension.key,
      score: MIN_SCORE,
      comment: "Not addressed.",
    })),
  };
}

async function store(
  prisma: PrismaClient,
  answer: PracticeAnswerView,
  evaluation: Evaluation,
  evaluator: string,
  replace: boolean,
): Promise<"created" | "skipped"> {
  const rubric = rubricFor(answer.question.category);
  const scores = Object.fromEntries(
    evaluation.scores.map((entry) => [entry.dimension, entry.score]),
  );
  const data = {
    answerId: answer.id,
    overallScore: overallScore(rubric, scores),
    summary: evaluation.summary,
    evaluator,
    rubricVersion: rubric.version,
    scores: {
      create: evaluation.scores.map(({ dimension, score, comment }) => ({
        dimension,
        score,
        comment,
      })),
    },
  };
  try {
    await prisma.$transaction(async (tx) => {
      if (replace) await tx.feedback.deleteMany({ where: { answerId: answer.id } });
      await tx.feedback.create({ data });
    });
    return "created";
  } catch (error) {
    if (isUniqueViolation(error)) return "skipped";
    throw error;
  }
}

async function evaluateAnswer(
  prisma: PrismaClient,
  answer: PracticeAnswerView,
  evaluator: AnswerEvaluator,
  replace: boolean,
): Promise<AnswerFeedbackOutcome> {
  try {
    if (!answer.content.trim()) {
      const status = await store(
        prisma,
        answer,
        emptyAnswerEvaluation(answer),
        EMPTY_ANSWER_EVALUATOR_ID,
        replace,
      );
      return { answerId: answer.id, status };
    }
    const evaluation = await evaluator.evaluate(
      {
        question: answer.question,
        answer: { content: answer.content, timeSpentSec: answer.timeSpentSec },
        rubric: rubricFor(answer.question.category),
      },
      { signal: AbortSignal.timeout(EVALUATION_TIMEOUT_MS) },
    );
    const status = await store(prisma, answer, evaluation, evaluator.id, replace);
    return { answerId: answer.id, status };
  } catch (error) {
    // Logged server-side with the detail; the user sees a generic failure per answer.
    console.error(`Feedback for answer ${answer.id} failed`, error);
    return { answerId: answer.id, status: "failed", message: "Feedback could not be generated" };
  }
}

function needsModel(answer: PracticeAnswerView): boolean {
  return answer.content.trim().length > 0;
}

/** Answer ids among `answerIds` that already have feedback. */
async function withFeedback(prisma: PrismaClient, answerIds: string[]): Promise<Set<string>> {
  if (answerIds.length === 0) return new Set();
  const rows = await prisma.feedback.findMany({
    where: { answerId: { in: answerIds } },
    select: { answerId: true },
  });
  return new Set(rows.map((row) => row.answerId));
}

/**
 * Generates feedback for every answer in a submitted session that does not have it yet, or
 * for every answer when `regenerate` is set. Answers are evaluated concurrently (a session
 * has at most three).
 *
 * Order matters: leases first, then a re-check for feedback that a racing request finished
 * meanwhile, then the budget, charged only for answers this request will actually send to
 * the evaluator. If the budget refuses, the leases are released and nothing is evaluated.
 */
export async function generateSessionFeedback(
  prisma: PrismaClient,
  userId: string,
  sessionId: string,
  evaluator: AnswerEvaluator,
  { regenerate = false, now, budget = null }: GenerateFeedbackOptions = {},
): Promise<FeedbackResult> {
  const session = await getSession(prisma, userId, sessionId, { now });
  if (!session.ok) return { ok: false, error: "not_found" };
  if (session.value.status !== PracticeSessionStatus.SUBMITTED) {
    return { ok: false, error: "not_submitted" };
  }

  const answers = session.value.answers;
  const outcomes = new Map<string, AnswerFeedbackOutcome>();
  const skip = (answerId: string) => outcomes.set(answerId, { answerId, status: "skipped" });

  const existing = regenerate
    ? new Set<string>()
    : await withFeedback(
        prisma,
        answers.map((a) => a.id),
      );
  const candidates = answers.filter((answer) => !existing.has(answer.id));
  existing.forEach(skip);

  const holder = randomUUID();
  const leased: PracticeAnswerView[] = [];
  const release = (list: PracticeAnswerView[]) =>
    Promise.all(list.map((answer) => releaseLease(prisma, answer.id, holder)));

  for (const answer of candidates) {
    if (await acquireLease(prisma, answer.id, holder, { now })) {
      leased.push(answer);
    } else {
      outcomes.set(answer.id, { answerId: answer.id, status: "in_progress" });
    }
  }

  try {
    // A request that held the lease a moment ago may have just stored this feedback.
    const finished = regenerate
      ? new Set<string>()
      : await withFeedback(
          prisma,
          leased.map((a) => a.id),
        );
    const work = leased.filter((answer) => !finished.has(answer.id));
    finished.forEach(skip);

    const cost = work.filter(needsModel).length;
    if (budget && cost > 0) {
      const decision = await consumeFeedbackBudget(prisma, userId, cost, budget, { now });
      if (!decision.ok) return { ok: false, error: "rate_limited", retryAt: decision.retryAt };
    }

    const results = await Promise.all(
      work.map((answer) => evaluateAnswer(prisma, answer, evaluator, regenerate)),
    );
    for (const outcome of results) outcomes.set(outcome.answerId, outcome);
  } finally {
    await release(leased);
  }

  return { ok: true, value: answers.map((answer) => outcomes.get(answer.id)!) };
}

/**
 * Stored feedback for a session's answers, keyed by answer id, scores in rubric order.
 * Scoped by owner like every other session read.
 */
export async function getSessionFeedback(
  prisma: PrismaClient,
  userId: string,
  sessionId: string,
): Promise<Map<string, FeedbackView>> {
  const rows = await prisma.feedback.findMany({
    where: { answer: { sessionId, session: { userId } } },
    select: {
      answerId: true,
      overallScore: true,
      summary: true,
      evaluator: true,
      rubricVersion: true,
      createdAt: true,
      answer: { select: { question: { select: { category: true } } } },
      scores: { select: { dimension: true, score: true, comment: true } },
    },
  });

  return new Map(
    rows.map((row) => {
      const order = rubricFor(row.answer.question.category).dimensions.map((d) => d.key);
      const rank = (key: string) => (order.includes(key) ? order.indexOf(key) : order.length);
      const scores = [...row.scores]
        .sort(
          (a, b) => rank(a.dimension) - rank(b.dimension) || a.dimension.localeCompare(b.dimension),
        )
        .map((score) => ({ ...score, label: dimensionLabel(score.dimension) }));
      const { answerId, overallScore: overall, summary, evaluator, rubricVersion, createdAt } = row;
      return [
        answerId,
        { overallScore: overall, summary, evaluator, rubricVersion, createdAt, scores },
      ];
    }),
  );
}
