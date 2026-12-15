import { describe, expect, it } from "vitest";

import { isNextControlFlowError } from "./control-flow";

describe("isNextControlFlowError", () => {
  it.each([
    [{ digest: "NEXT_REDIRECT;replace;/practice/abc;307;" }, true],
    [{ digest: "NEXT_NOT_FOUND" }, true],
    [{ digest: "NEXT_HTTP_ERROR_FALLBACK;404" }, true],
    [new Error("NEXT_REDIRECT:/practice/abc"), true],
    [{ digest: "1234567" }, false],
    [new Error("database is down"), false],
    [null, false],
    ["NEXT_REDIRECT", false],
  ])("%j -> %s", (error, expected) => {
    expect(isNextControlFlowError(error)).toBe(expected);
  });
});
