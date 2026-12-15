import { SpanStatusCode } from "@opentelemetry/api";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { installTestTracing, parentSpanId } from "@/test/tracing";

import { withSpan } from "./tracing";

const tracing = installTestTracing();
afterAll(() => tracing.dispose());
beforeEach(() => tracing.reset());

describe("withSpan", () => {
  it("returns the result and ends the span with its attributes", async () => {
    await expect(withSpan("work", { "lattice.x": 1 }, async () => "done")).resolves.toBe("done");
    const [span] = tracing.spans();
    expect(span).toMatchObject({ name: "work", attributes: { "lattice.x": 1 } });
    expect(span!.status.code).toBe(SpanStatusCode.UNSET);
  });

  it("nests spans through awaits", async () => {
    await withSpan("outer", {}, async () => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      await withSpan("inner", {}, async () => undefined);
    });
    const [inner, outer] = tracing.spans();
    expect(inner!.name).toBe("inner");
    expect(parentSpanId(inner!)).toBe(outer!.spanContext().spanId);
    expect(inner!.spanContext().traceId).toBe(outer!.spanContext().traceId);
  });

  it("records the exception, marks the span as an error and rethrows", async () => {
    await expect(
      withSpan("boom", {}, async () => {
        throw new Error("kaput");
      }),
    ).rejects.toThrow("kaput");
    const [span] = tracing.spans();
    expect(span!.status).toEqual({ code: SpanStatusCode.ERROR, message: "kaput" });
    expect(span!.events.map((event) => event.name)).toEqual(["exception"]);
  });

  it("wraps a non-Error throw", async () => {
    await expect(
      withSpan("odd", {}, async () => {
        throw "just a string";
      }),
    ).rejects.toBe("just a string");
    expect(tracing.spans()[0]!.events[0]!.attributes).toMatchObject({
      "exception.message": "just a string",
    });
  });

  it("leaves the span unset for errors the caller marks as expected", async () => {
    const redirect = new Error("NEXT_REDIRECT");
    await expect(
      withSpan(
        "action",
        {},
        async () => {
          throw redirect;
        },
        { isExpected: (error) => error === redirect },
      ),
    ).rejects.toBe(redirect);
    const [span] = tracing.spans();
    expect(span!.status.code).toBe(SpanStatusCode.UNSET);
    expect(span!.events).toEqual([]);
  });
});
