import { describe, expect, it } from "vitest";

import { jsonEqual, MAX_RENDERED_LENGTH, renderValue } from "./value";

describe("jsonEqual", () => {
  it("compares primitives strictly, treating -0 as 0", () => {
    expect(jsonEqual(1, 1)).toBe(true);
    expect(jsonEqual("1", 1)).toBe(false);
    expect(jsonEqual(-0, 0)).toBe(true);
    expect(jsonEqual(null, null)).toBe(true);
    expect(jsonEqual(undefined, null)).toBe(false);
    expect(jsonEqual(false, 0)).toBe(false);
  });

  it("never equals NaN or Infinity, which JSON cannot express", () => {
    expect(jsonEqual(NaN, 0)).toBe(false);
    expect(jsonEqual(Infinity, 1)).toBe(false);
  });

  it("compares arrays element by element and by length", () => {
    expect(jsonEqual([1, [2, 3]], [1, [2, 3]])).toBe(true);
    expect(jsonEqual([1, 2], [2, 1])).toBe(false);
    expect(jsonEqual([1], [1, 2])).toBe(false);
    expect(jsonEqual({ 0: 1 }, [1])).toBe(false);
  });

  it("compares objects by keys, ignoring key order", () => {
    expect(jsonEqual({ a: 1, b: [2] }, { b: [2], a: 1 })).toBe(true);
    expect(jsonEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(jsonEqual({ a: 1, c: 2 }, { a: 1, b: 2 })).toBe(false);
    expect(jsonEqual([], {})).toBe(false);
    expect(jsonEqual(null, {})).toBe(false);
  });

  it("rejects class instances and other non-plain objects", () => {
    expect(jsonEqual(new Map([["a", 1]]), { a: 1 })).toBe(false);
    expect(jsonEqual(new Set([1]), [1])).toBe(false);
    expect(jsonEqual(Object.create(null, { a: { value: 1, enumerable: true } }), { a: 1 })).toBe(
      true,
    );
  });
});

describe("renderValue", () => {
  it("renders JSON where it can", () => {
    expect(renderValue([1, "a", { b: null }])).toBe('[1,"a",{"b":null}]');
    expect(renderValue("x")).toBe('"x"');
  });

  it("labels values JSON cannot show instead of throwing", () => {
    expect(renderValue(undefined)).toBe("undefined");
    expect(renderValue(NaN)).toBe("NaN");
    expect(renderValue(-Infinity)).toBe("-Infinity");
    expect(renderValue(() => 1)).toBe("[function]");
    expect(renderValue(BigInt(10))).toBe("10n");
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    expect(renderValue(cycle)).toBe("[unserializable value]");
  });

  it("truncates long values with an ellipsis", () => {
    const rendered = renderValue("x".repeat(1000));
    expect(rendered).toHaveLength(MAX_RENDERED_LENGTH);
    expect(rendered.endsWith("…")).toBe(true);
  });
});
