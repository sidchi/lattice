import { logger } from "@/lib/observability/logger";
import { withSpan } from "@/lib/observability/tracing";

import {
  type AnswerEvaluator,
  type Evaluation,
  EvaluationError,
  type EvaluationInput,
  type EvaluationUsage,
} from "./evaluator";
import { parseEvaluationReply } from "./output";
import {
  buildEvaluationPrompt,
  buildRepairMessage,
  DEFAULT_PROMPT_VERSION,
  type PromptVersion,
} from "./prompt";

/**
 * The narrowest possible view of a chat model: messages in, text out. Provider adapters
 * (see ./providers) implement it in a few dozen lines each; nothing else in Lattice knows
 * which vendor is on the other end.
 */
export interface ChatModel {
  /** "provider:model", used as the stored evaluator id. */
  readonly id: string;
  /**
   * The reply text, or the text with the provider's token usage. A bare string stays valid so
   * a minimal adapter (or a test double) needs nothing more than the text.
   */
  complete(request: ChatRequest): Promise<string | ChatCompletion>;
}

export type ChatCompletion = {
  text: string;
  usage?: { inputTokens?: number; outputTokens?: number };
};

export type ChatMessage = { role: "user" | "assistant"; content: string };

export type ChatRequest = {
  system: string;
  messages: ChatMessage[];
  maxTokens: number;
  /** Low temperature: grading should be as repeatable as the provider allows. */
  temperature: number;
  signal?: AbortSignal;
};

export type LlmEvaluatorOptions = {
  /** Total attempts including the first. A second attempt sends a repair message. */
  maxAttempts?: number;
  maxTokens?: number;
  /** Which prompt to send (see PROMPT_VERSIONS). */
  promptVersion?: PromptVersion;
};

/**
 * Rubric evaluator over any {@link ChatModel}. Builds the prompt, parses and validates the
 * reply, and on invalid output makes one repair attempt that shows the model its own reply
 * and what was wrong with it, which fixes most formatting slips for the price of one call.
 * Provider errors are not retried here: the adapter owns transport-level retries and a
 * failed answer can simply be re-requested by the user.
 */
export class LlmEvaluator implements AnswerEvaluator {
  readonly id: string;
  readonly promptVersion: PromptVersion;
  private readonly maxAttempts: number;
  private readonly maxTokens: number;

  constructor(
    private readonly model: ChatModel,
    {
      maxAttempts = 2,
      maxTokens = 1_200,
      promptVersion = DEFAULT_PROMPT_VERSION,
    }: LlmEvaluatorOptions = {},
  ) {
    this.id = model.id;
    this.promptVersion = promptVersion;
    this.maxAttempts = Math.max(1, maxAttempts);
    this.maxTokens = maxTokens;
  }

  async evaluate(
    input: EvaluationInput,
    { signal }: { signal?: AbortSignal } = {},
  ): Promise<Evaluation> {
    const prompt = buildEvaluationPrompt(input, this.promptVersion);
    if (prompt.injectionSignals.length > 0) {
      // Signal kinds only: answer text never goes to logs.
      logger.warn("feedback.injection_signals", {
        evaluator: this.id,
        category: input.rubric.category,
        signals: prompt.injectionSignals,
      });
    }
    const messages: ChatMessage[] = [{ role: "user", content: prompt.user }];
    const usage: EvaluationUsage = { modelCalls: 0 };
    let lastError: EvaluationError | undefined;

    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      const reply = await this.call(
        {
          system: prompt.system,
          messages,
          maxTokens: this.maxTokens,
          temperature: 0,
          signal,
        },
        usage,
        attempt,
      );
      try {
        return { ...parseEvaluationReply(reply, input.rubric), usage };
      } catch (error) {
        if (!(error instanceof EvaluationError)) throw error;
        lastError = error;
        messages.push(
          { role: "assistant", content: reply },
          { role: "user", content: buildRepairMessage(error.message) },
        );
      }
    }
    throw lastError!;
  }

  /** One provider call inside a `llm.complete` span, adding its usage to `usage`. */
  private call(request: ChatRequest, usage: EvaluationUsage, attempt: number): Promise<string> {
    return withSpan(
      "llm.complete",
      {
        "gen_ai.request.model": this.model.id,
        "gen_ai.request.max_tokens": request.maxTokens,
        "gen_ai.request.temperature": request.temperature,
        "lattice.llm.attempt": attempt,
      },
      async (span) => {
        const completion = await this.model.complete(request);
        const { text, usage: tokens } =
          typeof completion === "string" ? { text: completion, usage: undefined } : completion;
        usage.modelCalls += 1;
        if (tokens?.inputTokens !== undefined) {
          usage.inputTokens = (usage.inputTokens ?? 0) + tokens.inputTokens;
          span.setAttribute("gen_ai.usage.input_tokens", tokens.inputTokens);
        }
        if (tokens?.outputTokens !== undefined) {
          usage.outputTokens = (usage.outputTokens ?? 0) + tokens.outputTokens;
          span.setAttribute("gen_ai.usage.output_tokens", tokens.outputTokens);
        }
        return text;
      },
    );
  }
}
