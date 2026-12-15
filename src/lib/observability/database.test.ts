// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createTestDatabase, type TestDatabase } from "@/test/db";
import { installTestTracing, parentSpanId } from "@/test/tracing";

import { getRequestContext, runWithRequestContext } from "./context";
import { recordQuery, SLOW_QUERY_MS } from "./database";
import { withSpan } from "./tracing";

const tracing = installTestTracing();
let db: TestDatabase;

beforeAll(async () => {
  db = await createTestDatabase();
});
afterAll(async () => {
  await db.dispose();
  await tracing.dispose();
});
beforeEach(() => tracing.reset());

describe("recordQuery", () => {
  const at = new Date("2026-12-15T03:00:00.000Z");

  it("creates a finished span covering the query, named after the SQL verb", () => {
    recordQuery({ timestamp: at, duration: 25, query: "select * from User where id = ?" });
    const [span] = tracing.spans();
    expect(span).toMatchObject({
      name: "db SELECT",
      attributes: {
        "db.system": "prisma",
        "db.operation.name": "SELECT",
        "db.query.text": "select * from User where id = ?",
      },
    });
    expect(span!.endTime[0] * 1_000 + span!.endTime[1] / 1e6).toBeCloseTo(at.getTime(), 0);
    expect(
      (span!.endTime[0] - span!.startTime[0]) * 1_000 +
        (span!.endTime[1] - span!.startTime[1]) / 1e6,
    ).toBeCloseTo(25, 0);
  });

  it("falls back to a generic name for an empty statement", () => {
    recordQuery({ timestamp: at, duration: 1, query: "" });
    expect(tracing.spans()[0]!.name).toBe("db QUERY");
  });

  it("counts against the current request only", () => {
    recordQuery({ timestamp: at, duration: 1, query: "select 1" });
    runWithRequestContext("req-12345678", () => {
      recordQuery({ timestamp: at, duration: 1, query: "select 1" });
      recordQuery({ timestamp: at, duration: 1, query: "select 2" });
      expect(getRequestContext()?.queryCount).toBe(2);
    });
  });

  it("warns about slow queries, with a bounded statement and no parameters", async () => {
    vi.stubEnv("LOG_LEVEL", "warn");
    vi.resetModules();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fresh = await import("./database");

    fresh.recordQuery({ timestamp: at, duration: 10, query: "select 1" });
    expect(warn).not.toHaveBeenCalled();
    fresh.recordQuery({
      timestamp: at,
      duration: SLOW_QUERY_MS,
      query: `select ${"x".repeat(1_000)}`,
    });

    expect(warn).toHaveBeenCalledOnce();
    const line = JSON.parse(String(warn.mock.calls[0]![0]));
    expect(line).toMatchObject({ message: "slow query", durationMs: SLOW_QUERY_MS });
    expect(line.query.length).toBeLessThanOrEqual(301);
  });
});

describe("a real client", () => {
  it("emits query events that become child spans and a per-request query count", async () => {
    let count = 0;
    await runWithRequestContext("req-12345678", async () => {
      await withSpan("handler", {}, async () => {
        await db.prisma.user.create({ data: { email: "obs@example.com" } });
        await db.prisma.user.findMany();
      });
      count = getRequestContext()!.queryCount;
    });

    const handler = tracing.spansNamed("handler")[0]!;
    const queries = tracing.spansNamed(/^db /);
    expect(queries.length).toBeGreaterThanOrEqual(2);
    expect(count).toBe(queries.length);
    expect(queries.map((span) => span.attributes["db.operation.name"])).toEqual(
      expect.arrayContaining(["INSERT", "SELECT"]),
    );
    for (const query of queries) {
      expect(parentSpanId(query)).toBe(handler.spanContext().spanId);
      // Parameter values (the email) must never reach a span.
      expect(JSON.stringify(query.attributes)).not.toContain("obs@example.com");
    }
  });
});
