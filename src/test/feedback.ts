import { vi } from "vitest";

import type { AnswerEvaluator, Evaluation, EvaluationInput } from "@/lib/feedback/evaluator";
import { rubricFor } from "@/lib/feedback/rubric";

/** A valid evaluation for `category`'s rubric with every dimension at `score`. */
export function evaluationFor(
  category: EvaluationInput["question"]["category"],
  score = 3,
  summary = "Solid answer; quantify the scale.",
): Evaluation {
  return {
    summary,
    scores: rubricFor(category).dimensions.map((dimension) => ({
      dimension: dimension.key,
      score,
      comment: `Comment on ${dimension.key}.`,
    })),
  };
}

export function evaluationInput(
  content = "Use a token bucket per client, stored in Redis.",
  category: EvaluationInput["question"]["category"] = "SYSTEM_DESIGN",
): EvaluationInput {
  return {
    question: {
      title: "Design a distributed rate limiter",
      prompt: "Design a rate limiter for a public API serving many clients.",
      category,
      difficulty: "MEDIUM",
      timeLimitSec: 45 * 60,
    },
    answer: { content, timeSpentSec: 600 },
    rubric: rubricFor(category),
  };
}

/** An evaluator that scores every dimension `score` and records its inputs. */
export function fixedEvaluator(score = 4, id = "fake:model-1") {
  const inputs: EvaluationInput[] = [];
  const evaluator = {
    id,
    evaluate: vi.fn(async (input: EvaluationInput): Promise<Evaluation> => {
      inputs.push(input);
      return evaluationFor(input.question.category, score, `Scored ${score}.`);
    }),
  } satisfies AnswerEvaluator;
  return { evaluator, inputs };
}

/**
 * An evaluator that blocks until released, so a test can act while it is "calling the model".
 * `running` resolves once the first call has started.
 */
export function blockingEvaluator(score = 3, id = "fake:model-1") {
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const running = new Promise<void>((resolve) => (started = resolve));
  const evaluator = {
    id,
    evaluate: vi.fn(async (input: EvaluationInput): Promise<Evaluation> => {
      started();
      await gate;
      return evaluationFor(input.question.category, score);
    }),
  } satisfies AnswerEvaluator;
  return { evaluator, running, release };
}
