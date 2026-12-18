import type { CodingExample } from "./examples";
import { jsonEqual, renderValue } from "./value";

/**
 * The runner's engine: compiles the candidate's code and calls their function with each
 * example's arguments. Deliberately free of browser APIs and of anything but
 * `./value`, so it is unit-tested in Node and bundled unchanged into the Web Worker
 * (`sandbox.worker.ts`), the only place untrusted code actually runs.
 */

export type RunRequest = { code: string; functionName: string; examples: CodingExample[] };

export type RunStatus =
  /** Every example was attempted; each has its own pass/fail. */
  | "completed"
  /** The code did not parse (or threw while defining its functions). */
  | "compile_error"
  /** The code ran but did not define a function with the expected name. */
  | "missing_function"
  /** The run was killed at the time limit (set by the client, never by this module). */
  | "timeout"
  /** The worker itself failed (could not start, or died). */
  | "crashed";

export type ExampleResult = {
  name: string;
  passed: boolean;
  /** What the function returned, rendered and truncated. Absent when it threw. */
  actual?: string;
  /** The thrown error, or why the example did not finish. */
  error?: string;
};

export type RunReport = { status: RunStatus; message?: string; results: ExampleResult[] };

export type RunHooks = {
  /** Called just before an example runs, so a hang can be attributed to it. */
  onStart?: (name: string) => void;
  onResult?: (result: ExampleResult) => void;
};

/**
 * Names shadowed with `undefined` inside the candidate's scope. Best effort, not a security
 * boundary: it stops accidental network calls from a practice answer, while the real isolation
 * is the Worker itself (no DOM, no cookies, no storage, no access to the page's JavaScript).
 */
const SHADOWED_GLOBALS = [
  "fetch",
  "XMLHttpRequest",
  "WebSocket",
  "EventSource",
  "importScripts",
  "indexedDB",
  "caches",
  "postMessage",
] as const;

/** Longest error message kept for display. */
const MAX_ERROR_LENGTH = 300;

function describeError(error: unknown): string {
  const text =
    error instanceof Error
      ? `${error.name}: ${error.message}`
      : `Threw ${renderValue(error, MAX_ERROR_LENGTH)}`;
  return text.length > MAX_ERROR_LENGTH ? `${text.slice(0, MAX_ERROR_LENGTH - 1)}…` : text;
}

type Compiled =
  | { ok: true; fn: (...args: unknown[]) => unknown }
  | { ok: false; status: "compile_error" | "missing_function"; message: string };

function compile({ code, functionName }: Pick<RunRequest, "code" | "functionName">): Compiled {
  try {
    // `functionName` is validated as a plain identifier wherever examples are defined, so
    // splicing it into the wrapper cannot inject code. The trailing newline and semicolon keep
    // a final `// comment` or a missing `;` in the candidate's code from swallowing the return.
    const factory = new Function(
      ...SHADOWED_GLOBALS,
      `"use strict";\n${code}\n;return typeof ${functionName} === "function" ? ${functionName} : undefined;`,
    ) as (...shadowed: undefined[]) => ((...args: unknown[]) => unknown) | undefined;
    const fn = factory(...SHADOWED_GLOBALS.map(() => undefined));
    if (fn) return { ok: true, fn };
    return {
      ok: false,
      status: "missing_function",
      message: `Define a function named ${functionName}; the examples call it by that name.`,
    };
  } catch (error) {
    return { ok: false, status: "compile_error", message: describeError(error) };
  }
}

/**
 * Runs every example in order and reports each result through `hooks`. Examples are isolated
 * from each other: arguments are structured-cloned per example, so a solution that mutates
 * its input cannot change what the next example sees, and a throw fails only that example.
 *
 * A function that never returns blocks this call forever; the caller owns the time limit and
 * kills the worker (see `worker-client.ts`).
 */
export async function executeExamples(
  request: RunRequest,
  hooks: RunHooks = {},
): Promise<{ status: Exclude<RunStatus, "timeout">; message?: string }> {
  const compiled = compile(request);
  if (!compiled.ok) return { status: compiled.status, message: compiled.message };

  for (const example of request.examples) {
    hooks.onStart?.(example.name);
    let result: ExampleResult;
    try {
      const actual = await compiled.fn(...structuredClone(example.args));
      result = {
        name: example.name,
        passed: jsonEqual(actual, example.expected),
        actual: renderValue(actual),
      };
    } catch (error) {
      result = { name: example.name, passed: false, error: describeError(error) };
    }
    hooks.onResult?.(result);
  }
  return { status: "completed" };
}

/** Convenience for tests and non-worker callers: runs everything and returns the full report. */
export async function runExamples(request: RunRequest): Promise<RunReport> {
  const results: ExampleResult[] = [];
  const outcome = await executeExamples(request, { onResult: (result) => results.push(result) });
  return { ...outcome, results };
}
