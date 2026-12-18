import { describe, expect, it } from "vitest";

import {
  describeEvidence,
  type ExecutionEvidence,
  normalizeEvidence,
  readEvidence,
  type ReportedRun,
  reportedRunSchema,
  summarizeEvidence,
} from "./evidence";
import type { CodingExample } from "./examples";
import { fingerprint } from "./fingerprint";

const NOW = new Date("2026-12-18T04:00:00.000Z");
const code = "const add = (a, b) => a + b;";
const examples: CodingExample[] = [
  { name: "small", args: [1, 2], expected: 3 },
  { name: "negative", args: [-1, 1], expected: 0 },
  { name: "big", args: [10, 20], expected: 30 },
];

const reported = (overrides: Partial<ReportedRun> = {}): ReportedRun => ({
  codeFingerprint: fingerprint(code),
  status: "completed",
  results: [
    { name: "small", passed: true, actual: "3" },
    { name: "negative", passed: false, actual: "5" },
    { name: "big", passed: true, actual: "30" },
  ],
  ...overrides,
});

describe("normalizeEvidence", () => {
  it("rebuilds the evidence from the question's own examples and the server's clock", () => {
    expect(normalizeEvidence(reported(), code, examples, NOW)).toEqual({
      codeFingerprint: fingerprint(code),
      ranAt: "2026-12-18T04:00:00.000Z",
      status: "completed",
      total: 3,
      results: [
        { name: "small", passed: true, input: "[1,2]", expected: "3", actual: "3" },
        { name: "negative", passed: false, input: "[-1,1]", expected: "0", actual: "5" },
        { name: "big", passed: true, input: "[10,20]", expected: "30", actual: "30" },
      ],
    });
  });

  it("discards a run of different code", () => {
    expect(normalizeEvidence(reported(), `${code} // edited`, examples, NOW)).toBeNull();
  });

  it("ignores results for examples the question does not have, and repeats", () => {
    const evidence = normalizeEvidence(
      reported({
        results: [
          { name: "invented", passed: true },
          { name: "small", passed: true, actual: "3" },
          { name: "small", passed: false },
        ],
      }),
      code,
      examples,
      NOW,
    );
    expect(evidence?.results.map((result) => result.name)).toEqual(["small"]);
  });

  it("orders results like the examples, whatever order the client sent", () => {
    const evidence = normalizeEvidence(
      reported({
        results: [
          { name: "big", passed: true },
          { name: "small", passed: true },
        ],
      }),
      code,
      examples,
      NOW,
    );
    expect(evidence?.results.map((result) => result.name)).toEqual(["small", "big"]);
  });

  it("discards a completed run that matches no example", () => {
    expect(
      normalizeEvidence(
        reported({ results: [{ name: "invented", passed: true }] }),
        code,
        examples,
        NOW,
      ),
    ).toBeNull();
  });

  it("keeps a failed run that explains itself without results", () => {
    const evidence = normalizeEvidence(
      reported({ status: "compile_error", message: "SyntaxError: Unexpected token", results: [] }),
      code,
      examples,
      NOW,
    );
    expect(evidence).toMatchObject({
      status: "compile_error",
      message: "SyntaxError: Unexpected token",
      total: 3,
      results: [],
    });
  });

  it("carries a thrown error through", () => {
    const evidence = normalizeEvidence(
      reported({ results: [{ name: "small", passed: false, error: "TypeError: x" }] }),
      code,
      examples,
      NOW,
    );
    expect(evidence?.results[0]).toMatchObject({ passed: false, error: "TypeError: x" });
    expect(evidence?.results[0]).not.toHaveProperty("actual");
  });
});

describe("reportedRunSchema", () => {
  it("bounds what a client may send", () => {
    expect(reportedRunSchema.safeParse(reported()).success).toBe(true);
    expect(reportedRunSchema.safeParse(reported({ status: "great" as never })).success).toBe(false);
    expect(
      reportedRunSchema.safeParse(
        reported({
          results: Array.from({ length: 21 }, (_, i) => ({ name: `e${i}`, passed: true })),
        }),
      ).success,
    ).toBe(false);
    expect(
      reportedRunSchema.safeParse(
        reported({ results: [{ name: "small", passed: true, actual: "x".repeat(201) }] }),
      ).success,
    ).toBe(false);
  });
});

describe("readEvidence", () => {
  const stored = normalizeEvidence(reported(), code, examples, NOW)!;
  const raw = JSON.stringify(stored);

  it("returns evidence that matches the current code", () => {
    expect(readEvidence(raw, code)).toEqual(stored);
  });

  it("returns null once the code has changed", () => {
    expect(readEvidence(raw, `${code}\n`)).toBeNull();
  });

  it("returns null for missing, malformed or off-schema data", () => {
    expect(readEvidence(null, code)).toBeNull();
    expect(readEvidence(undefined, code)).toBeNull();
    expect(readEvidence("", code)).toBeNull();
    expect(readEvidence("{not json", code)).toBeNull();
    expect(readEvidence(JSON.stringify({ ...stored, status: "wat" }), code)).toBeNull();
  });
});

describe("summaries", () => {
  const base = normalizeEvidence(reported(), code, examples, NOW)!;
  const with_ = (overrides: Partial<ExecutionEvidence>): ExecutionEvidence => ({
    ...base,
    ...overrides,
  });

  it("counts passes against the examples that exist", () => {
    expect(summarizeEvidence(base)).toEqual({ passed: 2, ran: 3, total: 3 });
    expect(describeEvidence(base)).toBe("2 of 3 examples passed");
  });

  it("says so when only some examples ran", () => {
    expect(
      describeEvidence(with_({ results: base.results.slice(0, 1), status: "completed" })),
    ).toBe("1 of 3 examples passed (1 run)");
  });

  it("describes failures that stopped the run", () => {
    expect(describeEvidence(with_({ status: "compile_error", results: [] }))).toMatch(
      /did not compile/,
    );
    expect(describeEvidence(with_({ status: "missing_function", results: [] }))).toMatch(
      /not defined/,
    );
    expect(describeEvidence(with_({ status: "timeout" }))).toBe(
      "2 of 3 examples passed; the run timed out.",
    );
    expect(describeEvidence(with_({ status: "crashed" }))).toMatch(/runner failed/);
  });

  it("uses the singular for one example", () => {
    expect(describeEvidence(with_({ total: 1, results: base.results.slice(0, 1) }))).toBe(
      "1 of 1 example passed",
    );
  });
});
