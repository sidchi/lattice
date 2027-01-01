import type { ExecutionEvidence } from "@/lib/coding/evidence";
import type { Difficulty, QuestionCategory } from "@/generated/prisma/enums";

import type { Rubric } from "./rubric";

/**
 * The provider-agnostic seam for scoring answers. Anything that can turn (question, answer,
 * rubric) into per-dimension scores implements this: an LLM-backed evaluator over any chat
 * provider, the deterministic offline heuristic, or a test double.
 *
 * Evaluators return *raw* scores only. The overall score and persistence are the feedback
 * service's job, so every evaluator is held to the same validation and the same arithmetic.
 */
export interface AnswerEvaluator {
  /** Stored with the feedback (e.g. "anthropic:claude-sonnet-4-5" or "heuristic-v1"). */
  readonly id: string;
  /** The prompt version a model-backed evaluator sends; absent when there is no prompt. */
  readonly promptVersion?: number;
  evaluate(input: EvaluationInput, options?: { signal?: AbortSignal }): Promise<Evaluation>;
}

export type EvaluationInput = {
  question: {
    title: string;
    prompt: string;
    category: QuestionCategory;
    difficulty: Difficulty;
    timeLimitSec: number;
  };
  answer: {
    content: string;
    timeSpentSec: number;
    /**
     * The latest run of the question's example tests against exactly this code, as reported
     * by the candidate's browser (roadmap item 16). Absent when the question is not runnable,
     * the code was never run, or it was edited after the run.
     */
    execution?: ExecutionEvidence;
  };
  rubric: Rubric;
};

export type DimensionEvaluation = { dimension: string; score: number; comment: string };

/** What one evaluation cost, as far as the evaluator can tell. */
export type EvaluationUsage = {
  /** Provider calls made, including a repair attempt. */
  modelCalls: number;
  /** Tokens sent and received summed over those calls; absent when the provider did not say. */
  inputTokens?: number;
  outputTokens?: number;
};

export type Evaluation = {
  /** Two or three sentences: the verdict and the single most useful thing to improve. */
  summary: string;
  /** Exactly one entry per rubric dimension. */
  scores: DimensionEvaluation[];
  /** Filled in by evaluators that call a model; the service stores it with the feedback. */
  usage?: EvaluationUsage;
};

/** Thrown when an evaluator cannot produce a valid evaluation (bad output, provider error). */
export class EvaluationError extends Error {
  constructor(
    message: string,
    readonly kind: "invalid_output" | "provider_error" | "timeout",
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "EvaluationError";
  }
}
