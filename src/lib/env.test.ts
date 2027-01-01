import { describe, expect, it } from "vitest";

import {
  DEFAULT_FEEDBACK_BUDGET,
  EnvValidationError,
  getAuthConfig,
  getFeedbackBudgetPolicy,
  getLlmConfig,
  getShadowConfig,
  parseServerEnv,
} from "./env";

describe("parseServerEnv", () => {
  it("accepts an empty environment and defaults NODE_ENV", () => {
    expect(parseServerEnv({})).toEqual({ NODE_ENV: "development" });
  });

  it("treats empty strings as unset", () => {
    const env = parseServerEnv({ NODE_ENV: "test", DATABASE_URL: "", NEXTAUTH_URL: "" });
    expect(env).toEqual({ NODE_ENV: "test" });
  });

  it("accepts a fully configured environment", () => {
    const env = parseServerEnv({
      NODE_ENV: "production",
      DATABASE_URL: "file:./dev.db",
      NEXTAUTH_URL: "https://lattice.example.com",
      NEXTAUTH_SECRET: "x".repeat(32),
      GOOGLE_CLIENT_ID: "client-id",
      GOOGLE_CLIENT_SECRET: "client-secret",
    });
    expect(env.NEXTAUTH_URL).toBe("https://lattice.example.com");
  });

  it("rejects an unknown NODE_ENV", () => {
    expect(() => parseServerEnv({ NODE_ENV: "staging" })).toThrow(EnvValidationError);
  });

  it("rejects a malformed NEXTAUTH_URL and names the variable", () => {
    expect(() => parseServerEnv({ NEXTAUTH_URL: "not a url" })).toThrow(/NEXTAUTH_URL/);
  });

  it("rejects a short NEXTAUTH_SECRET", () => {
    expect(() => parseServerEnv({ NEXTAUTH_SECRET: "too-short" })).toThrow(/at least 32/);
  });

  it("requires Google OAuth credentials as a pair", () => {
    expect(() => parseServerEnv({ GOOGLE_CLIENT_ID: "client-id" })).toThrow(/set together/);
  });

  it("requires NEXTAUTH_SECRET once Google sign-in is configured", () => {
    expect(() =>
      parseServerEnv({ GOOGLE_CLIENT_ID: "client-id", GOOGLE_CLIENT_SECRET: "client-secret" }),
    ).toThrow(/NEXTAUTH_SECRET is required/);
  });

  it("reports every issue at once", () => {
    try {
      parseServerEnv({ NODE_ENV: "staging", NEXTAUTH_URL: "nope" });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(EnvValidationError);
      expect((error as EnvValidationError).issues).toHaveLength(2);
    }
  });
});

describe("database configuration", () => {
  const postgres = "postgresql://app:secret@db.example.com:5432/lattice";

  it.each(["file:./dev.db", postgres, "postgres://app@localhost/lattice"])("accepts %s", (url) => {
    expect(parseServerEnv({ DATABASE_URL: url }).DATABASE_URL).toBe(url);
  });

  it("rejects an unsupported scheme without echoing the URL", () => {
    try {
      parseServerEnv({ DATABASE_URL: "mysql://root:hunter2@localhost/lattice" });
      expect.unreachable();
    } catch (error) {
      expect(String(error)).toMatch(/DATABASE_URL: Unsupported DATABASE_URL scheme "mysql"/);
      expect(String(error)).not.toContain("hunter2");
    }
  });

  it("accepts DIRECT_URL only next to a Postgres DATABASE_URL", () => {
    expect(parseServerEnv({ DATABASE_URL: postgres, DIRECT_URL: postgres }).DIRECT_URL).toBe(
      postgres,
    );
    expect(() => parseServerEnv({ DIRECT_URL: postgres })).toThrow(/DIRECT_URL is for Postgres/);
    expect(() => parseServerEnv({ DATABASE_URL: postgres, DIRECT_URL: "file:x.db" })).toThrow(
      /DIRECT_URL is for Postgres/,
    );
  });

  it("refuses SQLite on Vercel, including the default", () => {
    expect(() => parseServerEnv({ VERCEL: "1" })).toThrow(/must be a Postgres URL on Vercel/);
    expect(() => parseServerEnv({ VERCEL: "1", DATABASE_URL: "file:./dev.db" })).toThrow(
      /must be a Postgres URL on Vercel/,
    );
    expect(parseServerEnv({ VERCEL: "1", DATABASE_URL: postgres }).VERCEL).toBe("1");
  });
});

describe("demo mode and cron settings", () => {
  const secret = "s".repeat(32);

  it.each([
    ["true", true],
    ["1", true],
    ["false", false],
    ["0", false],
  ])("parses DEMO_MODE=%s", (raw, expected) => {
    expect(parseServerEnv({ DEMO_MODE: raw, NEXTAUTH_SECRET: secret }).DEMO_MODE).toBe(expected);
  });

  it("rejects other DEMO_MODE values", () => {
    expect(() => parseServerEnv({ DEMO_MODE: "yes" })).toThrow(/DEMO_MODE/);
  });

  it("requires NEXTAUTH_SECRET for demo mode", () => {
    expect(() => parseServerEnv({ DEMO_MODE: "true" })).toThrow(
      /NEXTAUTH_SECRET is required when DEMO_MODE is on/,
    );
  });

  it("requires a reasonably long CRON_SECRET", () => {
    expect(() => parseServerEnv({ CRON_SECRET: "short" })).toThrow(/CRON_SECRET/);
    expect(parseServerEnv({ CRON_SECRET: "c".repeat(16) }).CRON_SECRET).toBe("c".repeat(16));
  });
});

describe("getAuthConfig", () => {
  const secret = "s".repeat(32);
  const google = { GOOGLE_CLIENT_ID: "client-id", GOOGLE_CLIENT_SECRET: "client-secret" };

  it("is null when no sign-in method is configured", () => {
    expect(getAuthConfig(parseServerEnv({ NEXTAUTH_SECRET: secret }))).toBeNull();
    expect(
      getAuthConfig(parseServerEnv({ NEXTAUTH_SECRET: secret, DEMO_MODE: "false" })),
    ).toBeNull();
  });

  it("returns the Google credentials and secret when fully configured", () => {
    const env = parseServerEnv({ NEXTAUTH_SECRET: secret, ...google });
    expect(getAuthConfig(env)).toEqual({
      secret,
      google: { clientId: "client-id", clientSecret: "client-secret" },
      demo: false,
    });
  });

  it("enables sign-in with demo mode alone", () => {
    const env = parseServerEnv({ NEXTAUTH_SECRET: secret, DEMO_MODE: "true" });
    expect(getAuthConfig(env)).toEqual({ secret, google: null, demo: true });
  });

  it("offers both methods together", () => {
    const env = parseServerEnv({ NEXTAUTH_SECRET: secret, DEMO_MODE: "true", ...google });
    expect(getAuthConfig(env)).toMatchObject({ google: { clientId: "client-id" }, demo: true });
  });
});

describe("LLM configuration", () => {
  const remote = { LLM_PROVIDER: "anthropic", LLM_API_KEY: "test-key", LLM_MODEL: "test-model" };

  it("defaults to the heuristic evaluator", () => {
    expect(getLlmConfig(parseServerEnv({}))).toBeNull();
    expect(getLlmConfig(parseServerEnv({ LLM_PROVIDER: "heuristic" }))).toBeNull();
  });

  it("returns the provider settings when fully configured", () => {
    expect(getLlmConfig(parseServerEnv(remote))).toEqual({
      provider: "anthropic",
      apiKey: "test-key",
      model: "test-model",
    });
    const openai = parseServerEnv({
      ...remote,
      LLM_PROVIDER: "openai",
      LLM_BASE_URL: "http://localhost:11434/v1",
    });
    expect(getLlmConfig(openai)).toMatchObject({
      provider: "openai",
      baseUrl: "http://localhost:11434/v1",
    });
  });

  it.each(["LLM_API_KEY", "LLM_MODEL"])("requires %s for a remote provider", (name) => {
    expect(() => parseServerEnv({ ...remote, [name]: "" })).toThrow(/required when LLM_PROVIDER/);
  });

  it("rejects provider settings without a remote provider", () => {
    expect(() => parseServerEnv({ LLM_API_KEY: "test-key" })).toThrow(/need LLM_PROVIDER/);
    expect(() => parseServerEnv({ LLM_PROVIDER: "heuristic", LLM_MODEL: "x" })).toThrow(
      /need LLM_PROVIDER/,
    );
  });

  it("rejects an unknown provider and a malformed base URL", () => {
    expect(() => parseServerEnv({ ...remote, LLM_PROVIDER: "antropic" })).toThrow(/LLM_PROVIDER/);
    expect(() => parseServerEnv({ ...remote, LLM_BASE_URL: "localhost" })).toThrow(/LLM_BASE_URL/);
  });
});

describe("feedback budget", () => {
  it("defaults to a burst of three sessions and a steady refill", () => {
    expect(getFeedbackBudgetPolicy(parseServerEnv({}))).toEqual(DEFAULT_FEEDBACK_BUDGET);
    expect(DEFAULT_FEEDBACK_BUDGET).toEqual({ capacity: 9, refillPerHour: 20 });
  });

  it("reads overrides from the environment", () => {
    const env = parseServerEnv({
      FEEDBACK_BUDGET_CAPACITY: "30",
      FEEDBACK_BUDGET_REFILL_PER_HOUR: "7.5",
    });
    expect(getFeedbackBudgetPolicy(env)).toEqual({ capacity: 30, refillPerHour: 7.5 });
  });

  it("rejects a capacity smaller than one session, so every session can get feedback", () => {
    expect(() => parseServerEnv({ FEEDBACK_BUDGET_CAPACITY: "2" })).toThrow(
      /FEEDBACK_BUDGET_CAPACITY: must be at least 3/,
    );
  });

  it.each(["0", "-1", "abc", "Infinity"])("rejects a refill rate of %s", (value) => {
    expect(() => parseServerEnv({ FEEDBACK_BUDGET_REFILL_PER_HOUR: value })).toThrow(
      /FEEDBACK_BUDGET_REFILL_PER_HOUR/,
    );
  });

  it("rejects a fractional capacity", () => {
    expect(() => parseServerEnv({ FEEDBACK_BUDGET_CAPACITY: "4.5" })).toThrow(
      /FEEDBACK_BUDGET_CAPACITY/,
    );
  });
});

describe("ADMIN_EMAILS", () => {
  it("accepts a list of addresses separated by commas or spaces", () => {
    expect(parseServerEnv({ ADMIN_EMAILS: "ada@example.com, bob@example.com" }).ADMIN_EMAILS).toBe(
      "ada@example.com, bob@example.com",
    );
  });

  it("is optional", () => {
    expect(parseServerEnv({}).ADMIN_EMAILS).toBeUndefined();
    expect(parseServerEnv({ ADMIN_EMAILS: "" }).ADMIN_EMAILS).toBeUndefined();
  });

  it("rejects an entry that is not an email address, naming it", () => {
    expect(() => parseServerEnv({ ADMIN_EMAILS: "ada@example.com, not-an-email" })).toThrow(
      /ADMIN_EMAILS: "not-an-email" is not an email address/,
    );
  });
});

describe("shadow evaluation settings", () => {
  const live = { LLM_PROVIDER: "anthropic", LLM_API_KEY: "test-key", LLM_MODEL: "model-a" };
  const shadowOf = (extra: Record<string, string>) =>
    getShadowConfig(parseServerEnv({ ...live, ...extra }));

  it("is off by default, and with a sample rate of 0", () => {
    expect(shadowOf({})).toBeNull();
    expect(shadowOf({ SHADOW_PROMPT_VERSION: "2", SHADOW_SAMPLE_RATE: "0" })).toBeNull();
  });

  it("builds the candidate from the live settings plus what differs", () => {
    expect(shadowOf({ SHADOW_PROMPT_VERSION: "2", SHADOW_SAMPLE_RATE: "0.1" })).toEqual({
      sampleRate: 0.1,
      llm: { provider: "anthropic", apiKey: "test-key", model: "model-a", promptVersion: 2 },
    });
    expect(shadowOf({ SHADOW_LLM_MODEL: "model-b", SHADOW_SAMPLE_RATE: "1" })?.llm.model).toBe(
      "model-b",
    );
  });

  it("promotes a prompt version through LLM_PROMPT_VERSION", () => {
    const env = parseServerEnv({ ...live, LLM_PROMPT_VERSION: "2" });
    expect(getLlmConfig(env)?.promptVersion).toBe(2);
  });

  it.each([
    [{ SHADOW_PROMPT_VERSION: "2" }, /SHADOW_SAMPLE_RATE is required/],
    [{ SHADOW_SAMPLE_RATE: "0.5" }, /unlike the live one/],
    [{ SHADOW_SAMPLE_RATE: "0.5", SHADOW_LLM_MODEL: "model-a" }, /unlike the live one/],
    [{ SHADOW_SAMPLE_RATE: "1.5", SHADOW_PROMPT_VERSION: "2" }, /SHADOW_SAMPLE_RATE/],
    [{ LLM_PROMPT_VERSION: "9" }, /must be one of 1, 2/],
  ])("rejects %j", (extra, message) => {
    expect(() => shadowOf(extra as Record<string, string>)).toThrow(message);
  });

  it("needs a model-backed live evaluator", () => {
    expect(() => parseServerEnv({ SHADOW_SAMPLE_RATE: "0.5" })).toThrow(/need LLM_PROVIDER/);
  });
});
