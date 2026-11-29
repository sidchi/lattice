import { describe, expect, it } from "vitest";

import { EnvValidationError, getAuthConfig, getLlmConfig, parseServerEnv } from "./env";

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
