import { describe, expect, it } from "vitest";

import {
  codingExampleSchema,
  functionNameSchema,
  parseStoredExamples,
  serializeExample,
} from "./examples";

describe("functionNameSchema", () => {
  it.each(["twoSum", "_helper", "$f", "a1"])("accepts %s", (name) => {
    expect(functionNameSchema.safeParse(name).success).toBe(true);
  });

  it.each(["", "1abc", "two sum", "a-b", "f(); evil()", "a.b", "x".repeat(65)])(
    "rejects %j, because the name is spliced into code",
    (name) => {
      expect(functionNameSchema.safeParse(name).success).toBe(false);
    },
  );
});

describe("codingExampleSchema", () => {
  it("accepts JSON arguments and expected values", () => {
    expect(
      codingExampleSchema.safeParse({ name: "ok", args: [[1, 2], "x", null], expected: { a: [1] } })
        .success,
    ).toBe(true);
  });

  it("rejects values JSON cannot round-trip", () => {
    expect(codingExampleSchema.safeParse({ name: "x", args: [NaN], expected: 1 }).success).toBe(
      false,
    );
    expect(
      codingExampleSchema.safeParse({ name: "x", args: [], expected: undefined }).success,
    ).toBe(false);
    expect(codingExampleSchema.safeParse({ name: " ", args: [], expected: 1 }).success).toBe(false);
  });
});

describe("stored examples", () => {
  it("round-trips through JSON text", () => {
    const example = { name: "pair", args: [[2, 7], 9], expected: [0, 1] };
    const stored = { name: example.name, ...serializeExample(example) };
    expect(parseStoredExamples([stored])).toEqual([example]);
  });

  it("drops rows that are not valid examples instead of throwing", () => {
    const good = { name: "good", args: "[1]", expected: "2" };
    expect(
      parseStoredExamples([
        { name: "bad json", args: "[", expected: "1" },
        { name: "not an array", args: "1", expected: "1" },
        good,
      ]),
    ).toEqual([{ name: "good", args: [1], expected: 2 }]);
  });
});
