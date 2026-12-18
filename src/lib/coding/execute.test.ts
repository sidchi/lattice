// @vitest-environment node
import { describe, expect, it } from "vitest";

import { executeExamples, runExamples } from "./execute";

const add = (name: string, a: number, b: number, expected: number) => ({
  name,
  args: [a, b],
  expected,
});

describe("runExamples", () => {
  it("passes and fails each example independently", async () => {
    const report = await runExamples({
      code: "function add(a, b) { return a + b; }",
      functionName: "add",
      examples: [add("one", 1, 2, 3), add("wrong expectation", 2, 2, 5), add("zero", 0, 0, 0)],
    });
    expect(report.status).toBe("completed");
    expect(report.results).toEqual([
      { name: "one", passed: true, actual: "3" },
      { name: "wrong expectation", passed: false, actual: "4" },
      { name: "zero", passed: true, actual: "0" },
    ]);
  });

  it("finds arrow functions and function expressions bound with const", async () => {
    for (const code of [
      "const add = (a, b) => a + b;",
      "const add = function (a, b) { return a + b; };",
      "var add = (a, b) => a + b",
    ]) {
      const report = await runExamples({
        code,
        functionName: "add",
        examples: [add("sum", 2, 3, 5)],
      });
      expect(report.results[0]?.passed, code).toBe(true);
    }
  });

  it("is not derailed by a trailing line comment or a missing semicolon", async () => {
    const report = await runExamples({
      code: "const add = (a, b) => a + b // adds",
      functionName: "add",
      examples: [add("sum", 1, 1, 2)],
    });
    expect(report.results[0]?.passed).toBe(true);
  });

  it("reports a thrown error against its example and keeps going", async () => {
    const report = await runExamples({
      code: "function f(n) { if (n < 0) throw new RangeError('negative'); return n; }",
      functionName: "f",
      examples: [
        { name: "bad", args: [-1], expected: 0 },
        { name: "good", args: [4], expected: 4 },
      ],
    });
    expect(report.status).toBe("completed");
    expect(report.results[0]).toEqual({
      name: "bad",
      passed: false,
      error: "RangeError: negative",
    });
    expect(report.results[1]?.passed).toBe(true);
  });

  it("describes a thrown non-error value", async () => {
    const report = await runExamples({
      code: "function f() { throw 'boom'; }",
      functionName: "f",
      examples: [{ name: "x", args: [], expected: 1 }],
    });
    expect(report.results[0]?.error).toBe('Threw "boom"');
  });

  it("awaits async functions", async () => {
    const report = await runExamples({
      code: "async function f(n) { await null; return n * 2; }",
      functionName: "f",
      examples: [{ name: "double", args: [21], expected: 42 }],
    });
    expect(report.results[0]?.passed).toBe(true);
  });

  it("reports a syntax error as compile_error with no results", async () => {
    const report = await runExamples({
      code: "function f( { return 1; }",
      functionName: "f",
      examples: [{ name: "x", args: [], expected: 1 }],
    });
    expect(report.status).toBe("compile_error");
    expect(report.message).toMatch(/^SyntaxError/);
    expect(report.results).toEqual([]);
  });

  it("reports an error thrown while defining things as compile_error", async () => {
    const report = await runExamples({
      code: "const f = missing.value;",
      functionName: "f",
      examples: [{ name: "x", args: [], expected: 1 }],
    });
    expect(report.status).toBe("compile_error");
    expect(report.message).toMatch(/ReferenceError/);
  });

  it("asks for the function by name when it is not defined", async () => {
    const report = await runExamples({
      code: "function other() { return 1; }",
      functionName: "wanted",
      examples: [{ name: "x", args: [], expected: 1 }],
    });
    expect(report.status).toBe("missing_function");
    expect(report.message).toContain("wanted");
  });

  it("does not count a non-function with the right name", async () => {
    const report = await runExamples({
      code: "const wanted = 3;",
      functionName: "wanted",
      examples: [{ name: "x", args: [], expected: 1 }],
    });
    expect(report.status).toBe("missing_function");
  });

  it("gives every example its own copy of the arguments", async () => {
    const report = await runExamples({
      code: "function pop(list) { return list.pop(); }",
      functionName: "pop",
      examples: [
        { name: "first", args: [[1, 2, 3]], expected: 3 },
        { name: "second", args: [[1, 2, 3]], expected: 3 },
      ],
    });
    expect(report.results.map((result) => result.passed)).toEqual([true, true]);
  });

  it("does not let a mutating solution change the example it is judged against", async () => {
    const examples = [{ name: "sort", args: [[3, 1, 2]], expected: [1, 2, 3] }];
    const report = await runExamples({
      code: "function sortIt(a) { a.sort(); return a; }",
      functionName: "sortIt",
      examples,
    });
    expect(report.results[0]?.passed).toBe(true);
    expect(examples[0]?.args).toEqual([[3, 1, 2]]);
  });

  it("compares structurally, and shows what a failing example returned", async () => {
    const report = await runExamples({
      code: "function f() { return [1, 2, 3]; }",
      functionName: "f",
      examples: [
        { name: "equal", args: [], expected: [1, 2, 3] },
        { name: "different", args: [], expected: [3, 2, 1] },
      ],
    });
    expect(report.results).toEqual([
      { name: "equal", passed: true, actual: "[1,2,3]" },
      { name: "different", passed: false, actual: "[1,2,3]" },
    ]);
  });

  it("fails an example whose function returns nothing", async () => {
    const report = await runExamples({
      code: "function f() {}",
      functionName: "f",
      examples: [{ name: "x", args: [], expected: null }],
    });
    expect(report.results[0]).toEqual({ name: "x", passed: false, actual: "undefined" });
  });

  it("hides network and messaging globals from the candidate's code", async () => {
    const report = await runExamples({
      code: "function f() { return [typeof fetch, typeof XMLHttpRequest, typeof WebSocket, typeof postMessage]; }",
      functionName: "f",
      examples: [
        {
          name: "shadowed",
          args: [],
          expected: ["undefined", "undefined", "undefined", "undefined"],
        },
      ],
    });
    expect(report.results[0]?.passed).toBe(true);
  });

  it("runs the code in strict mode", async () => {
    const report = await runExamples({
      code: "function f() { undeclared = 1; return 1; }",
      functionName: "f",
      examples: [{ name: "x", args: [], expected: 1 }],
    });
    expect(report.results[0]?.error).toMatch(/ReferenceError/);
  });
});

describe("executeExamples hooks", () => {
  it("announces each example before it runs, then its result", async () => {
    const events: string[] = [];
    await executeExamples(
      {
        code: "function f(n) { return n; }",
        functionName: "f",
        examples: [
          { name: "a", args: [1], expected: 1 },
          { name: "b", args: [2], expected: 3 },
        ],
      },
      {
        onStart: (name) => events.push(`start ${name}`),
        onResult: (result) => events.push(`${result.passed ? "pass" : "fail"} ${result.name}`),
      },
    );
    expect(events).toEqual(["start a", "pass a", "start b", "fail b"]);
  });
});
