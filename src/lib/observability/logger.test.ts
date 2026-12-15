import { afterAll, describe, expect, it } from "vitest";

import { installTestTracing } from "@/test/tracing";

import { runWithRequestContext } from "./context";
import { createLogger, type LogRecord, resolveLogLevel, serializeError } from "./logger";
import { withSpan } from "./tracing";

const tracing = installTestTracing();
afterAll(() => tracing.dispose());

function capture(options: Parameters<typeof createLogger>[0] = {}) {
  const records: LogRecord[] = [];
  const logger = createLogger({
    sink: (record) => records.push(record),
    clock: () => new Date("2026-12-15T03:00:00.000Z"),
    ...options,
  });
  return { logger, records, lines: () => records.map((r) => JSON.parse(r.line)) };
}

describe("createLogger", () => {
  it("writes one JSON object per line with time, level and message", () => {
    const { logger, lines } = capture();
    logger.info("hello", { answerId: "a1", durationMs: 12 });
    expect(lines()).toEqual([
      {
        time: "2026-12-15T03:00:00.000Z",
        level: "info",
        message: "hello",
        answerId: "a1",
        durationMs: 12,
      },
    ]);
  });

  it("drops lines below the configured level", () => {
    const { logger, records } = capture({ level: "warn" });
    logger.debug("d");
    logger.info("i");
    logger.warn("w");
    logger.error("e");
    expect(records.map((r) => r.level)).toEqual(["warn", "error"]);
  });

  it("silent writes nothing", () => {
    const { logger, records } = capture({ level: "silent" });
    logger.error("e");
    expect(records).toEqual([]);
  });

  it("child loggers add bindings, and call-site fields win over bindings", () => {
    const { logger, lines } = capture();
    logger.child({ component: "worker", region: "a" }).child({ region: "b" }).info("x");
    expect(lines()[0]).toMatchObject({ component: "worker", region: "b" });
  });

  it("does not let a field overwrite the reserved keys", () => {
    const { logger, lines } = capture();
    logger.info("real", { level: "debug", message: "fake", time: "never" });
    expect(lines()[0]).toMatchObject({
      level: "info",
      message: "real",
      time: "2026-12-15T03:00:00.000Z",
    });
  });

  it("redacts secret-looking keys at any depth, leaving the rest", () => {
    const { logger, lines } = capture();
    logger.info("call", {
      apiKey: "sk-live-123",
      headers: { Authorization: "Bearer abc", accept: "json" },
      nested: { deep: { LLM_API_KEY: "k", sessionToken: "t", ok: 1 } },
    });
    const line = lines()[0];
    expect(line.apiKey).toBe("[redacted]");
    expect(line.headers).toEqual({ Authorization: "[redacted]", accept: "json" });
    expect(line.nested.deep).toEqual({
      LLM_API_KEY: "[redacted]",
      sessionToken: "[redacted]",
      ok: 1,
    });
    expect(JSON.stringify(line)).not.toMatch(/sk-live|Bearer abc/);
  });

  it("serializes errors with name, message, stack and cause", () => {
    const { logger, lines } = capture();
    logger.error("failed", { error: new Error("outer", { cause: new TypeError("inner") }) });
    const { error } = lines()[0];
    expect(error).toMatchObject({ name: "Error", message: "outer", cause: { name: "TypeError" } });
    expect(error.stack).toContain("outer");
    expect(error.cause.message).toBe("inner");
  });

  it("truncates huge strings, deep objects and long arrays", () => {
    const { logger, lines } = capture();
    const deep = { a: { b: { c: { d: { e: 1 } } } } };
    logger.info("big", {
      text: "x".repeat(5_000),
      deep,
      list: Array.from({ length: 80 }, (_, i) => i),
    });
    const line = lines()[0];
    expect(line.text.length).toBeLessThan(2_100);
    expect(line.deep.a.b.c).toBe("[truncated]");
    expect(line.list).toHaveLength(50);
  });

  it("renders dates as ISO strings and bigints as strings", () => {
    const { logger, lines } = capture();
    logger.info("types", { at: new Date("2026-01-02T03:04:05.000Z"), n: BigInt("10") });
    expect(lines()[0]).toMatchObject({ at: "2026-01-02T03:04:05.000Z", n: "10" });
  });

  it("adds the request id inside a request context", () => {
    const { logger, lines } = capture();
    logger.info("outside");
    runWithRequestContext("req-12345678", () => logger.info("inside"));
    expect(lines()[0]).not.toHaveProperty("requestId");
    expect(lines()[1]).toMatchObject({ requestId: "req-12345678" });
  });

  it("adds trace and span ids inside a span, so logs join traces", async () => {
    const { logger, lines } = capture();
    await withSpan("unit", {}, async (span) => {
      logger.info("in span");
      expect(lines()[0]).toMatchObject({
        traceId: span.spanContext().traceId,
        spanId: span.spanContext().spanId,
      });
    });
  });
});

describe("serializeError", () => {
  it("passes non-errors through", () => {
    expect(serializeError("boom")).toBe("boom");
  });
});

describe("resolveLogLevel", () => {
  it.each([
    [{ LOG_LEVEL: "debug", NODE_ENV: "production" }, "debug"],
    [{ LOG_LEVEL: "WARN" }, "warn"],
    [{ LOG_LEVEL: "loud", NODE_ENV: "production" }, "info"],
    [{ NODE_ENV: "test" }, "warn"],
    [{ NODE_ENV: "production" }, "info"],
    [{}, "info"],
  ])("%j resolves to %s", (env, expected) => {
    expect(resolveLogLevel(env)).toBe(expected);
  });
});
