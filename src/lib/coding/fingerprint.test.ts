import { describe, expect, it } from "vitest";

import { fingerprint } from "./fingerprint";

describe("fingerprint", () => {
  it("is deterministic", () => {
    expect(fingerprint("function f() {}")).toBe(fingerprint("function f() {}"));
  });

  it("changes with any edit, including whitespace and case", () => {
    const base = fingerprint("return a + b;");
    for (const edited of ["return a+b;", "return a + b; ", "Return a + b;", "return b + a;", ""]) {
      expect(fingerprint(edited)).not.toBe(base);
    }
  });

  it("does not collide across a few thousand similar strings", () => {
    const seen = new Set(Array.from({ length: 5_000 }, (_, i) => fingerprint(`const n = ${i};`)));
    expect(seen.size).toBe(5_000);
  });

  it("handles non-ASCII text", () => {
    expect(fingerprint("// ünïcödé ✓")).toMatch(/^[0-9a-z]+-[0-9a-z]+$/);
  });
});
