import { parseArgs } from "node:util";

import { questions } from "@/lib/seed/questions";

import type { AnswerEvaluator } from "../evaluator";
import { GOLDEN_SET, GOLDEN_SET_GRADER, type GoldenCase } from "./golden-set";
import { renderMarkdown } from "./report";
import {
  type CalibrationThresholds,
  checkThresholds,
  resolveGoldenSet,
  runCalibration,
  summarize,
} from "./runner";

/**
 * `npm run eval:feedback`: runs an evaluator over the golden set and prints a Markdown report.
 * The logic lives here, with its I/O injected, so it is unit-tested; scripts/eval-feedback.ts
 * only wires it to the real process.
 */

/**
 * Floors for the offline heuristic, applied by `--check` and in CI. They sit just under its
 * measured agreement so a change that makes it worse fails, while the committed report
 * (docs/calibration/heuristic-v1.md, kept current by a test) shows the exact numbers.
 */
export const HEURISTIC_THRESHOLDS: CalibrationThresholds = {
  minWithinOne: 0.8,
  minQwk: 0.6,
  maxAbsBias: 0.75,
};

export const USAGE = `Usage: npm run eval:feedback -- [options]

Runs an answer evaluator over the calibration golden set and prints a Markdown report.

  --evaluator <heuristic|configured>  Which evaluator (default: configured, i.e. LLM_* env vars;
                                      the heuristic when none are set)
  --case <id>                         Only this case; repeatable
  --concurrency <n>                   Cases evaluated at once (default 3)
  --timeout-ms <ms>                   Per-case budget (default 90000)
  --min-within-one <0-1>              Fail below this within-one agreement
  --min-qwk <-1-1>                    Fail below this quadratic weighted kappa
  --max-bias <points>                 Fail if |bias| exceeds this
  --max-failures <n>                  Failed cases tolerated (default 0)
  --check                             Apply the heuristic's committed floors (heuristic only)
  --out <file.md>                     Also write the report to a file
  --json <file.json>                  Write the summary and per-case results as JSON
  -h, --help                          Show this help

Exit codes: 0 pass, 1 a threshold failed, 2 usage or configuration error.`;

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

export type CliOptions = {
  evaluator: "heuristic" | "configured";
  cases: string[];
  concurrency: number;
  timeoutMs: number;
  thresholds: CalibrationThresholds;
  out?: string;
  json?: string;
  help: boolean;
};

function number(name: string, raw: string | undefined, { min, max }: { min: number; max: number }) {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (raw.trim() === "" || !Number.isFinite(value) || value < min || value > max) {
    throw new UsageError(`--${name} must be a number from ${min} to ${max}, got "${raw}"`);
  }
  return value;
}

export function parseCliArgs(argv: readonly string[]): CliOptions {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      strict: true,
      allowPositionals: false,
      options: {
        evaluator: { type: "string", default: "configured" },
        case: { type: "string", multiple: true, default: [] },
        concurrency: { type: "string" },
        "timeout-ms": { type: "string" },
        "min-within-one": { type: "string" },
        "min-qwk": { type: "string" },
        "max-bias": { type: "string" },
        "max-failures": { type: "string" },
        check: { type: "boolean", default: false },
        out: { type: "string" },
        json: { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  const { values } = parsed;

  const evaluator = values.evaluator;
  if (evaluator !== "heuristic" && evaluator !== "configured") {
    throw new UsageError(`--evaluator must be "heuristic" or "configured", got "${evaluator}"`);
  }
  if (values.check && evaluator !== "heuristic") {
    throw new UsageError(
      "--check applies the heuristic's floors; for an LLM pass explicit --min-* thresholds",
    );
  }

  const explicit: CalibrationThresholds = Object.fromEntries(
    Object.entries({
      minWithinOne: number("min-within-one", values["min-within-one"], { min: 0, max: 1 }),
      minQwk: number("min-qwk", values["min-qwk"], { min: -1, max: 1 }),
      maxAbsBias: number("max-bias", values["max-bias"], { min: 0, max: 4 }),
      maxFailures: number("max-failures", values["max-failures"], { min: 0, max: 1_000 }),
    }).filter(([, value]) => value !== undefined),
  );

  return {
    evaluator,
    cases: values.case,
    concurrency: number("concurrency", values.concurrency, { min: 1, max: 32 }) ?? 3,
    timeoutMs: number("timeout-ms", values["timeout-ms"], { min: 1_000, max: 600_000 }) ?? 90_000,
    // Explicit flags override the committed floors key by key.
    thresholds: values.check ? { ...HEURISTIC_THRESHOLDS, ...explicit } : explicit,
    out: values.out,
    json: values.json,
    help: values.help,
  };
}

export type CliIo = {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  writeFile: (path: string, contents: string) => void;
  /** Builds the evaluator; may throw for invalid configuration (exit code 2). */
  createEvaluator: (kind: CliOptions["evaluator"]) => AnswerEvaluator;
  goldenSet?: readonly GoldenCase[];
};

/** Runs the CLI and returns the process exit code. */
export async function runCli(argv: readonly string[], io: CliIo): Promise<number> {
  let options: CliOptions;
  let evaluator: AnswerEvaluator;
  let cases;
  try {
    options = parseCliArgs(argv);
    if (options.help) {
      io.stdout(`${USAGE}\n`);
      return 0;
    }
    const all = resolveGoldenSet(io.goldenSet ?? GOLDEN_SET, questions);
    const unknown = options.cases.filter((id) => !all.some((c) => c.id === id));
    if (unknown.length > 0) throw new UsageError(`Unknown case(s): ${unknown.join(", ")}`);
    cases = options.cases.length > 0 ? all.filter((c) => options.cases.includes(c.id)) : all;
    evaluator = io.createEvaluator(options.evaluator);
  } catch (error) {
    io.stderr(`${error instanceof Error ? error.message : String(error)}\n`);
    if (error instanceof UsageError) io.stderr(`\n${USAGE}\n`);
    return 2;
  }

  io.stderr(`Evaluating ${cases.length} case(s) with ${evaluator.id}…\n`);
  const results = await runCalibration(evaluator, cases, {
    concurrency: options.concurrency,
    timeoutMs: options.timeoutMs,
    onCase: (result) =>
      io.stderr(
        result.status === "ok"
          ? `  ✓ ${result.id} (${result.durationMs} ms)\n`
          : `  ✗ ${result.id}: ${result.error}\n`,
      ),
  });
  const { id, promptVersion } = evaluator;
  const summary = summarize(
    promptVersion === undefined ? id : `${id} (prompt v${promptVersion})`,
    results,
  );
  const violations = checkThresholds(summary, options.thresholds);
  const report = renderMarkdown(summary, results, { grader: GOLDEN_SET_GRADER, violations });

  io.stdout(report);
  if (options.out) io.writeFile(options.out, report);
  if (options.json) {
    io.writeFile(
      options.json,
      `${JSON.stringify({ summary, thresholds: options.thresholds, violations, results }, null, 2)}\n`,
    );
  }
  if (violations.length > 0) {
    io.stderr(`Calibration thresholds failed:\n${violations.map((v) => `  - ${v}\n`).join("")}`);
    return 1;
  }
  return 0;
}
