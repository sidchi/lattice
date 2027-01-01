import type { PrismaClient } from "@/generated/prisma/client";
import { EMPTY_ANSWER_EVALUATOR_ID } from "./ids";
import { isUniqueViolation } from "@/lib/db-errors";
import { readEvidence } from "@/lib/coding/evidence";
import type { PracticeAnswerView } from "@/lib/practice/service";
import { refreshReviewCardForAnswer } from "@/lib/review/service";

import { logger } from "@/lib/observability/logger";
import { withSpan } from "@/lib/observability/tracing";

import type {
  AnswerEvaluator,
  DimensionEvaluation,
  Evaluation,
  EvaluationInput,
} from "./evaluator";
import { dimensionLabel, MIN_SCORE, overallScore, rubricFor } from "./rubric";

/**
 * Answer feedback: evaluate one answer and store the result, and read stored feedback back.
 *
 * Requests never call this directly any more: they enqueue a job (src/lib/feedback/jobs.ts)
 * and a worker (src/lib/feedback/worker.ts) calls {@link evaluateAndStore}. What stays here
 * is what a single evaluation guarantees, whoever runs it:
 *
 * - **Validated and computed here, not by the evaluator.** The overall score is the
 *   rubric-weighted mean of the dimension scores, so every evaluator gets the same arithmetic.
 * - **Empty answers cost nothing.** They get a fixed minimum score without calling the model.
 * - **Replace is atomic.** Regenerating deletes the old feedback and inserts the new one in
 *   one transaction, so a failed regenerate keeps the previous feedback.
 * - **The review queue follows.** Storing feedback refreshes the question's review card in the
 *   same transaction (src/lib/review/service.ts), so a regenerate replaces the old score there
 *   too.
 * - **At most one row per answer.** `Feedback.answerId` is unique. If an insert still races
 *   (a worker whose claim lapsed mid-call), the loser reports `skipped` instead of failing.
 */

export { EMPTY_ANSWER_EVALUATOR_ID };

const log = logger.child({ component: "feedback.service" });

/** What an evaluation cost; stored on the feedback row (see `Feedback` in the schema). */
export type StoredUsage = {
  latencyMs: number;
  modelCalls: number;
  inputTokens?: number;
  outputTokens?: number;
};

/** Per-answer time budget for one evaluation, including the evaluator's own retries. */
export const EVALUATION_TIMEOUT_MS = 90_000;

/** What an evaluation needs to know about an answer. */
export type EvaluableAnswer = Pick<PracticeAnswerView, "id" | "content" | "timeSpentSec"> & {
  question: Pick<
    PracticeAnswerView["question"],
    "title" | "prompt" | "category" | "difficulty" | "timeLimitSec"
  >;
  /** Raw stored example-run JSON (`Answer.runEvidence`); read only if it matches `content`. */
  runEvidence?: string | null;
};

export type FeedbackView = {
  overallScore: number;
  summary: string;
  evaluator: string;
  rubricVersion: number;
  createdAt: Date;
  scores: { dimension: string; label: string; score: number; comment: string | null }[];
};

function emptyAnswerEvaluation(answer: EvaluableAnswer): Evaluation {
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
  answer: EvaluableAnswer,
  evaluation: Evaluation,
  evaluator: string,
  replace: boolean,
  usage: StoredUsage,
  promptVersion: number | null = null,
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
    promptVersion,
    latencyMs: usage.latencyMs,
    modelCalls: usage.modelCalls,
    inputTokens: usage.inputTokens ?? null,
    outputTokens: usage.outputTokens ?? null,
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
      // Same transaction: feedback never exists without the review queue having seen it.
      await refreshReviewCardForAnswer(tx, answer.id);
    });
    return "created";
  } catch (error) {
    if (isUniqueViolation(error)) return "skipped";
    throw error;
  }
}

/** True when the answer has text, so evaluating it means a (possibly paid) model call. */
export function needsModel(answer: { content: string }): boolean {
  return answer.content.trim().length > 0;
}

/** What an evaluator is given for an answer. Shared with shadow runs so both see the same. */
function evaluationInput(answer: EvaluableAnswer): EvaluationInput {
  // Only a run of exactly this code counts; an edit after the run makes the evidence stale.
  const execution = readEvidence(answer.runEvidence, answer.content) ?? undefined;
  return {
    question: answer.question,
    answer: {
      content: answer.content,
      timeSpentSec: answer.timeSpentSec,
      ...(execution && { execution }),
    },
    rubric: rubricFor(answer.question.category),
  };
}

/** A model evaluation that was just stored, with everything needed to compare another to it. */
export type StoredEvaluation = {
  answerId: string;
  input: EvaluationInput;
  evaluator: string;
  promptVersion: number | null;
  scores: DimensionEvaluation[];
  usage: StoredUsage;
};

export type EvaluateOptions = {
  /** Replace existing feedback instead of skipping. */
  replace?: boolean;
  /** Called once a model's evaluation is stored; not for empty answers or skipped inserts. */
  onStored?: (stored: StoredEvaluation) => void;
};

/**
 * Evaluates one answer and stores the feedback, replacing existing feedback when `replace`
 * is set. Returns `skipped` when feedback already existed (and `replace` is off) by the time
 * of the insert. Throws if the evaluator fails or times out; the caller decides whether that
 * is worth a retry.
 */
export async function evaluateAndStore(
  prisma: PrismaClient,
  answer: EvaluableAnswer,
  evaluator: AnswerEvaluator,
  { replace = false, onStored }: EvaluateOptions = {},
): Promise<"created" | "skipped"> {
  if (!needsModel(answer)) {
    return store(
      prisma,
      answer,
      emptyAnswerEvaluation(answer),
      EMPTY_ANSWER_EVALUATOR_ID,
      replace,
      {
        latencyMs: 0,
        modelCalls: 0,
      },
    );
  }
  const input = evaluationInput(answer);
  const promptVersion = evaluator.promptVersion ?? null;
  return withSpan(
    "feedback.evaluate",
    {
      "lattice.answer_id": answer.id,
      "lattice.evaluator": evaluator.id,
      "lattice.question.category": answer.question.category,
      "lattice.answer.chars": answer.content.length,
      "lattice.answer.has_run_evidence": input.answer.execution !== undefined,
    },
    async (span) => {
      const started = performance.now();
      const { usage, ...evaluation } = await evaluator.evaluate(input, {
        signal: AbortSignal.timeout(EVALUATION_TIMEOUT_MS),
      });
      const cost: StoredUsage = {
        latencyMs: Math.round(performance.now() - started),
        modelCalls: usage?.modelCalls ?? 0,
        inputTokens: usage?.inputTokens,
        outputTokens: usage?.outputTokens,
      };
      span.setAttributes({
        "lattice.evaluation.latency_ms": cost.latencyMs,
        "lattice.evaluation.model_calls": cost.modelCalls,
        ...(cost.inputTokens !== undefined && { "gen_ai.usage.input_tokens": cost.inputTokens }),
        ...(cost.outputTokens !== undefined && { "gen_ai.usage.output_tokens": cost.outputTokens }),
      });
      log.info("answer evaluated", { answerId: answer.id, evaluator: evaluator.id, ...cost });
      const outcome = await store(
        prisma,
        answer,
        evaluation,
        evaluator.id,
        replace,
        cost,
        promptVersion,
      );
      if (outcome === "created") {
        onStored?.({
          answerId: answer.id,
          input,
          evaluator: evaluator.id,
          promptVersion,
          scores: evaluation.scores,
          usage: cost,
        });
      }
      return outcome;
    },
  );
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
