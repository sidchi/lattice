import { describe, expect, it } from "vitest";

import { countQuery, getRequestContext, requestIdFrom, runWithRequestContext } from "./context";

const headers = (value: string | null) => ({ get: () => value });

describe("requestIdFrom", () => {
  it("adopts a well-formed inbound id", () => {
    expect(requestIdFrom(headers("abc-123_DEF.456"))).toBe("abc-123_DEF.456");
  });

  it.each([
    ["missing", null],
    ["too short", "abc"],
    ["too long", "a".repeat(65)],
    ["containing a newline (log injection)", 'abcdefgh\n{"level":"error"}'],
    ["containing spaces", "abcd efgh"],
  ])("generates a fresh id when the inbound one is %s", (_label, value) => {
    expect(requestIdFrom(headers(value), () => "generated-id")).toBe("generated-id");
  });

  it("generates an id when there are no headers at all", () => {
    expect(requestIdFrom(undefined, () => "generated-id")).toBe("generated-id");
  });
});

describe("request context", () => {
  it("is absent outside a request and a no-op to count against", () => {
    expect(getRequestContext()).toBeUndefined();
    expect(() => countQuery()).not.toThrow();
  });

  it("carries the id and query count through awaits", async () => {
    await runWithRequestContext("req-00000001", async () => {
      await Promise.resolve();
      countQuery();
      await new Promise((resolve) => setTimeout(resolve, 1));
      countQuery();
      expect(getRequestContext()).toEqual({ requestId: "req-00000001", queryCount: 2 });
    });
  });

  it("keeps concurrent requests apart", async () => {
    const seen = await Promise.all(
      ["req-aaaaaaaa", "req-bbbbbbbb"].map((id) =>
        runWithRequestContext(id, async () => {
          await new Promise((resolve) => setTimeout(resolve, Math.random() * 5));
          return getRequestContext()?.requestId;
        }),
      ),
    );
    expect(seen).toEqual(["req-aaaaaaaa", "req-bbbbbbbb"]);
  });
});
