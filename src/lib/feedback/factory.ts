import { getLlmConfig, getServerEnv, getShadowConfig, type LlmConfig } from "@/lib/env";

import type { AnswerEvaluator } from "./evaluator";
import { HeuristicEvaluator } from "./heuristic";
import { LlmEvaluator } from "./llm-evaluator";
import { anthropicChatModel, type FetchLike, openAiChatModel } from "./providers";
import type { Shadow } from "./shadow";

/**
 * Picks the evaluator for the current configuration. The only place that maps configuration
 * to a provider; everything downstream depends on {@link AnswerEvaluator} alone.
 */
export function createEvaluator(
  config: LlmConfig | null,
  { fetch }: { fetch?: FetchLike } = {},
): AnswerEvaluator {
  if (!config) return new HeuristicEvaluator();
  const provider = { ...config, fetch };
  const model =
    config.provider === "anthropic" ? anthropicChatModel(provider) : openAiChatModel(provider);
  return new LlmEvaluator(model, { promptVersion: config.promptVersion });
}

/** The evaluator for this server process, built once from the validated environment. */
let cached: AnswerEvaluator | undefined;

export function getEvaluator(): AnswerEvaluator {
  cached ??= createEvaluator(getLlmConfig(getServerEnv()));
  return cached;
}

let heuristic: AnswerEvaluator | undefined;

/**
 * The evaluator for one user. Demo accounts always get the offline heuristic: anyone can
 * create one with a click, so letting them reach a paid model would turn the demo into a
 * free, unauthenticated LLM endpoint billed to this deployment. Real users get the
 * configured evaluator.
 */
export function getEvaluatorFor(user: { demoExpiresAt: Date | null }): AnswerEvaluator {
  if (!user.demoExpiresAt) return getEvaluator();
  heuristic ??= new HeuristicEvaluator();
  return heuristic;
}

let shadow: Shadow | null | undefined;

/**
 * The shadow candidate for one user's evaluations, if one is configured. Never for demo
 * accounts, for the same reason they never reach a paid model.
 */
export function getShadowFor(user: { demoExpiresAt: Date | null }): Shadow | null {
  if (user.demoExpiresAt) return null;
  if (shadow === undefined) {
    const config = getShadowConfig(getServerEnv());
    shadow = config && {
      evaluator: createEvaluator(config.llm),
      sampleRate: config.sampleRate,
    };
  }
  return shadow;
}
