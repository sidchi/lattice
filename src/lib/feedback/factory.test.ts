// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

import { evaluationFor, evaluationInput } from "@/test/feedback";

import { createEvaluator, getEvaluatorFor } from "./factory";
import { HeuristicEvaluator } from "./heuristic";
import { LlmEvaluator } from "./llm-evaluator";
import type { FetchLike } from "./providers";

describe("createEvaluator", () => {
  it("uses the offline heuristic without an LLM configuration", () => {
    expect(createEvaluator(null)).toBeInstanceOf(HeuristicEvaluator);
  });

  const reply = JSON.stringify(evaluationFor("SYSTEM_DESIGN", 4));

  it.each([
    [
      "anthropic",
      "https://api.anthropic.com/v1/messages",
      { content: [{ type: "text", text: reply }] },
    ],
    [
      "openai",
      "https://api.openai.com/v1/chat/completions",
      { choices: [{ message: { content: reply } }] },
    ],
  ] as const)("wires %s end to end", async (provider, url, body) => {
    const fetch = vi.fn<FetchLike>(async () => new Response(JSON.stringify(body)));

    const evaluator = createEvaluator(
      { provider, apiKey: "test-key", model: "test-model" },
      { fetch },
    );
    expect(evaluator).toBeInstanceOf(LlmEvaluator);
    expect(evaluator.id).toBe(`${provider}:test-model`);
    await expect(evaluator.evaluate(evaluationInput())).resolves.toMatchObject(
      evaluationFor("SYSTEM_DESIGN", 4),
    );
    expect(fetch.mock.calls[0]![0]).toBe(url);
  });
});

describe("getEvaluatorFor", () => {
  it("keeps demo accounts on the offline heuristic even when an LLM is configured", async () => {
    vi.resetModules();
    vi.stubEnv("LLM_PROVIDER", "anthropic");
    vi.stubEnv("LLM_API_KEY", "test-key");
    vi.stubEnv("LLM_MODEL", "test-model");
    const factory = await import("./factory");
    const { HeuristicEvaluator: FreshHeuristic } = await import("./heuristic");
    const { LlmEvaluator: FreshLlm } = await import("./llm-evaluator");

    expect(factory.getEvaluatorFor({ demoExpiresAt: new Date() })).toBeInstanceOf(FreshHeuristic);
    expect(factory.getEvaluatorFor({ demoExpiresAt: null })).toBeInstanceOf(FreshLlm);
  });

  it("gives real users the configured evaluator", () => {
    expect(getEvaluatorFor({ demoExpiresAt: null }).id).toBe(createEvaluator(null).id);
  });
});

describe("getShadowFor", () => {
  const configure = () => {
    vi.resetModules();
    vi.stubEnv("LLM_PROVIDER", "anthropic");
    vi.stubEnv("LLM_API_KEY", "test-key");
    vi.stubEnv("LLM_MODEL", "model-a");
    vi.stubEnv("SHADOW_PROMPT_VERSION", "2");
    vi.stubEnv("SHADOW_SAMPLE_RATE", "0.25");
    return import("./factory");
  };

  it("builds the configured candidate for real users", async () => {
    const { getShadowFor } = await configure();

    const shadow = getShadowFor({ demoExpiresAt: null });

    expect(shadow).toMatchObject({
      sampleRate: 0.25,
      evaluator: { id: "anthropic:model-a", promptVersion: 2 },
    });
  });

  it("never shadows a demo account, which must not reach a paid model", async () => {
    const { getShadowFor } = await configure();

    expect(getShadowFor({ demoExpiresAt: new Date() })).toBeNull();
  });
});
