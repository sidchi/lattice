import { createHash } from "node:crypto";

import type { PrismaClient } from "@/generated/prisma/client";
import { logger } from "@/lib/observability/logger";
import { withSpan } from "@/lib/observability/tracing";

import { type AnswerEvaluator, type Evaluation, EvaluationError } from "./evaluator";
import { validateEvaluation } from "./output";
import type { StoredEvaluation } from "./service";

/**
 * Shadow evaluation (roadmap item 21): repeat a sampled share of stored evaluations with a
 * candidate evaluator (a new prompt version, a new model, or both) and record how it scored
 * next to what the user was shown. The candidate's output is never displayed and never
 * affects feedback, review scheduling or the user's budget.
 *
 * Best effort by design: there is no queue or retry. A failure is recorded, because failure
 * rate is part of the promotion decision (see ./shadow-report), and a worker that dies first
 * simply loses a sample.
 */

const log = logger.child({ component: "feedback.shadow" });

/** Shorter than the live budget: nobody is waiting, and the function running it is. */
export const SHADOW_TIMEOUT_MS = 60_000;

export type Shadow = {
  evaluator: AnswerEvaluator;
  /** Share of stored evaluations to repeat, 0 to 1. */
  sampleRate: number;
};

/**
 * Whether this answer is in the candidate's sample. A hash rather than a random draw, so the
 * same answer gets the same decision on every regenerate (no re-rolling into the sample) and
 * each candidate gets its own, independent slice.
 */
export function isSampled(answerId: string, { evaluator, sampleRate }: Shadow): boolean {
  const key = `${evaluator.id}|${evaluator.promptVersion ?? ""}|${answerId}`;
  const bucket = createHash("sha256").update(key).digest().readUInt32BE(0) / 2 ** 32;
  return bucket < sampleRate;
}

/** Runs the candidate on one stored evaluation and records the pair. Never throws. */
export async function runShadowEvaluation(
  prisma: PrismaClient,
  live: StoredEvaluation,
  { evaluator }: Shadow,
  { timeoutMs = SHADOW_TIMEOUT_MS }: { timeoutMs?: number } = {},
): Promise<void> {
  try {
    await withSpan(
      "feedback.shadow",
      { "lattice.answer_id": live.answerId, "lattice.evaluator": evaluator.id },
      () => record(prisma, live, evaluator, timeoutMs),
    );
  } catch (error) {
    // Storage failed (for one, the answer was deleted meanwhile). The user's job is done.
    log.warn("Shadow evaluation could not be recorded", { answerId: live.answerId, error });
  }
}

async function record(
  prisma: PrismaClient,
  live: StoredEvaluation,
  evaluator: AnswerEvaluator,
  timeoutMs: number,
): Promise<void> {
  const { rubric } = live.input;
  const started = performance.now();
  let candidate: Evaluation | undefined;
  let errorKind: string | null = null;
  try {
    const raw = await evaluator.evaluate(live.input, { signal: AbortSignal.timeout(timeoutMs) });
    candidate = { ...validateEvaluation(raw, rubric), usage: raw.usage };
  } catch (error) {
    errorKind = error instanceof EvaluationError ? error.kind : "unknown";
    log.warn("Shadow evaluator failed", { answerId: live.answerId, errorKind, error });
  }
  const latencyMs = Math.round(performance.now() - started);

  const liveScores = new Map(live.scores.map((entry) => [entry.dimension, entry.score]));
  const key = {
    answerId: live.answerId,
    candidateEvaluator: evaluator.id,
    candidatePromptVersion: evaluator.promptVersion ?? null,
  };
  await prisma.$transaction([
    prisma.shadowEvaluation.deleteMany({ where: key }),
    prisma.shadowEvaluation.create({
      data: {
        ...key,
        liveEvaluator: live.evaluator,
        livePromptVersion: live.promptVersion,
        rubricVersion: rubric.version,
        errorKind,
        liveLatencyMs: live.usage.latencyMs,
        liveInputTokens: live.usage.inputTokens ?? null,
        liveOutputTokens: live.usage.outputTokens ?? null,
        latencyMs,
        inputTokens: candidate?.usage?.inputTokens ?? null,
        outputTokens: candidate?.usage?.outputTokens ?? null,
        scores: {
          create: (candidate?.scores ?? []).map(({ dimension, score }) => ({
            dimension,
            liveScore: liveScores.get(dimension)!,
            candidateScore: score,
          })),
        },
      },
    }),
  ]);
}
