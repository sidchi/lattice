import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { evaluationFor } from "@/test/feedback";

import type { AnswerEvaluator } from "../evaluator";
import { HeuristicEvaluator } from "../heuristic";
import { type CliIo, HEURISTIC_THRESHOLDS, parseCliArgs, runCli, USAGE } from "./cli";

const BASELINE = path.resolve(__dirname, "../../../../docs/calibration/heuristic-v1.md");

function io(evaluator: AnswerEvaluator = new HeuristicEvaluator()) {
  const out: string[] = [];
  const err: string[] = [];
  const files = new Map<string, string>();
  const kinds: string[] = [];
  const value: CliIo = {
    stdout: (text) => out.push(text),
    stderr: (text) => err.push(text),
    writeFile: (file, contents) => files.set(file, contents),
    createEvaluator: (kind) => {
      kinds.push(kind);
      return evaluator;
    },
  };
  return { io: value, out, err, files, kinds };
}

describe("parseCliArgs", () => {
  it("defaults to the configured evaluator and no thresholds", () => {
    expect(parseCliArgs([])).toEqual({
      evaluator: "configured",
      cases: [],
      concurrency: 3,
      timeoutMs: 90_000,
      thresholds: {},
      out: undefined,
      json: undefined,
      help: false,
    });
  });

  it("applies the heuristic floors with --check, overridable per flag", () => {
    expect(parseCliArgs(["--evaluator", "heuristic", "--check"]).thresholds).toEqual(
      HEURISTIC_THRESHOLDS,
    );
    expect(
      parseCliArgs(["--evaluator", "heuristic", "--check", "--min-qwk", "0.5"]).thresholds,
    ).toEqual({ ...HEURISTIC_THRESHOLDS, minQwk: 0.5 });
  });

  it("parses explicit thresholds, repeated cases and outputs", () => {
    const options = parseCliArgs([
      "--case=a",
      "--case=b",
      "--min-within-one=0.85",
      "--max-bias=0.3",
      "--max-failures=1",
      "--concurrency=1",
      "--out=r.md",
      "--json=r.json",
    ]);
    expect(options).toMatchObject({
      cases: ["a", "b"],
      concurrency: 1,
      out: "r.md",
      json: "r.json",
      thresholds: { minWithinOne: 0.85, maxAbsBias: 0.3, maxFailures: 1 },
    });
  });

  it.each([
    [["--evaluator", "gpt"], /--evaluator must be/],
    [["--check"], /--check applies the heuristic's floors/],
    [["--min-within-one", "85"], /from 0 to 1/],
    [["--concurrency", ""], /--concurrency must be a number/],
    [["--nope"], /Unknown option/],
    [["positional"], /positional/],
  ])("rejects %j", (argv, message) => {
    expect(() => parseCliArgs(argv)).toThrow(message);
  });
});

describe("runCli", () => {
  it("prints help", async () => {
    const run = io();
    expect(await runCli(["--help"], run.io)).toBe(0);
    expect(run.out.join("")).toBe(`${USAGE}\n`);
    expect(run.kinds).toEqual([]);
  });

  it("passes the heuristic's committed floors", async () => {
    const run = io();
    expect(await runCli(["--evaluator", "heuristic", "--check"], run.io)).toBe(0);
    expect(run.kinds).toEqual(["heuristic"]);
    expect(run.out.join("")).toContain("## Feedback calibration: `heuristic-v1`");
  });

  it("exits 1 and lists violations when a threshold fails", async () => {
    const run = io();
    expect(await runCli(["--evaluator", "heuristic", "--min-qwk", "0.99"], run.io)).toBe(1);
    expect(run.out.join("")).toContain("### Thresholds failed");
    expect(run.err.join("")).toMatch(/QWK 0\.\d\d is below 0\.99/);
  });

  it("exits 2 on usage errors, unknown cases and evaluator configuration errors", async () => {
    expect(await runCli(["--bogus"], io().io)).toBe(2);

    const unknown = io();
    expect(await runCli(["--case", "nope"], unknown.io)).toBe(2);
    expect(unknown.err.join("")).toContain("Unknown case(s): nope");

    const misconfigured = io();
    misconfigured.io.createEvaluator = () => {
      throw new Error("LLM_API_KEY and LLM_MODEL are required");
    };
    expect(await runCli([], misconfigured.io)).toBe(2);
    expect(misconfigured.err.join("")).toContain("LLM_API_KEY and LLM_MODEL are required");
    expect(misconfigured.err.join("")).not.toContain("Usage:");
  });

  it("runs only the selected cases and writes the Markdown and JSON reports", async () => {
    const run = io({
      id: "constant",
      evaluate: async (input) => evaluationFor(input.question.category, 3),
    });
    const code = await runCli(
      ["--case", "code-lru-cache-strong", "--out", "r.md", "--json", "r.json"],
      run.io,
    );
    expect(code).toBe(0);
    expect(run.files.get("r.md")).toBe(run.out.join(""));
    const json = JSON.parse(run.files.get("r.json")!);
    expect(json.summary).toMatchObject({ evaluator: "constant", cases: 1 });
    expect(json.results).toHaveLength(1);
    expect(json.violations).toEqual([]);
  });

  it("exits 1 when a case fails, since no failures are tolerated by default", async () => {
    const run = io({
      id: "down",
      evaluate: async () => {
        throw new Error("connect ECONNREFUSED");
      },
    });
    expect(await runCli(["--case", "code-lru-cache-strong"], run.io)).toBe(1);
    expect(run.err.join("")).toContain("✗ code-lru-cache-strong: connect ECONNREFUSED");
  });

  it("keeps the committed heuristic report current", async () => {
    // docs/calibration/heuristic-v1.md is quoted by the docs. If the heuristic, the rubric or
    // the golden set changes, regenerate it:
    //   npm run eval:feedback -- --evaluator heuristic --out docs/calibration/heuristic-v1.md
    const run = io();
    await runCli(["--evaluator", "heuristic"], run.io);
    expect(run.out.join("")).toBe(readFileSync(BASELINE, "utf8"));
  });
});
