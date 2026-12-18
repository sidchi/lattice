import { z } from "zod";

import { type CodingExample } from "./examples";
import { fingerprint } from "./fingerprint";
import { MAX_RENDERED_LENGTH, renderValue } from "./value";

/**
 * Execution evidence: what happened when the candidate's code ran against a question's
 * examples, kept with the answer so the evaluator can weigh it.
 *
 * Trust model. The code runs on the candidate's machine, so the pass/fail it reports can be
 * forged by anyone willing to call the server action by hand. That is acceptable here because
 * the evidence only ever informs the feedback shown back to that same user; it is never a
 * credential. Even so, the server does not store what the client sends verbatim:
 *
 * - results are kept only for examples the question really has, once each, in example order;
 * - the example inputs and expected values come from the database, not the client;
 * - the timestamp is the server's;
 * - evidence is tied to the exact code by a fingerprint and ignored the moment the answer
 *   text changes, so a green run cannot be attached to different code;
 * - the evaluator's prompt labels it as self-reported and example-limited.
 */

const text = (max: number) => z.string().max(max);

const runStatusSchema = z.enum([
  "completed",
  "compile_error",
  "missing_function",
  "timeout",
  "crashed",
]);

/** What the browser sends with a draft. */
export const reportedRunSchema = z.object({
  codeFingerprint: text(40),
  status: runStatusSchema,
  message: text(400).optional(),
  results: z
    .array(
      z.object({
        name: text(80),
        passed: z.boolean(),
        actual: text(MAX_RENDERED_LENGTH).optional(),
        error: text(400).optional(),
      }),
    )
    .max(20),
});

export type ReportedRun = z.infer<typeof reportedRunSchema>;

/** What the server stores and the evaluator reads. */
export const executionEvidenceSchema = z.object({
  codeFingerprint: text(40),
  ranAt: z.string().datetime(),
  status: runStatusSchema,
  message: text(400).optional(),
  /** How many examples the question had when the code ran. */
  total: z.number().int().min(0).max(20),
  results: z
    .array(
      z.object({
        name: text(80),
        passed: z.boolean(),
        input: text(MAX_RENDERED_LENGTH),
        expected: text(MAX_RENDERED_LENGTH),
        actual: text(MAX_RENDERED_LENGTH).optional(),
        error: text(400).optional(),
      }),
    )
    .max(20),
});

export type ExecutionEvidence = z.infer<typeof executionEvidenceSchema>;

/**
 * Turns a client report into storable evidence, or `null` when it should be discarded: the
 * code no longer matches the report's fingerprint, or no result matches a known example.
 */
export function normalizeEvidence(
  reported: ReportedRun,
  content: string,
  examples: readonly CodingExample[],
  now: Date,
): ExecutionEvidence | null {
  if (reported.codeFingerprint !== fingerprint(content)) return null;

  const byName = new Map(reported.results.map((result) => [result.name, result]));
  const results = examples.flatMap((example) => {
    const result = byName.get(example.name);
    return result
      ? [
          {
            name: example.name,
            passed: result.passed,
            input: renderValue(example.args),
            expected: renderValue(example.expected),
            ...(result.actual !== undefined && { actual: result.actual }),
            ...(result.error !== undefined && { error: result.error }),
          },
        ]
      : [];
  });
  // A run that produced no example results is only evidence if it says why (compile error...).
  if (results.length === 0 && reported.status === "completed") return null;

  return {
    codeFingerprint: reported.codeFingerprint,
    ranAt: now.toISOString(),
    status: reported.status,
    ...(reported.message !== undefined && { message: reported.message }),
    total: examples.length,
    results,
  };
}

/**
 * Reads stored evidence for an answer. Returns `null` when there is none, it does not parse,
 * or it was produced by different code than `content` (the answer was edited after the run).
 */
export function readEvidence(
  raw: string | null | undefined,
  content: string,
): ExecutionEvidence | null {
  if (!raw) return null;
  try {
    const parsed = executionEvidenceSchema.safeParse(JSON.parse(raw));
    return parsed.success && parsed.data.codeFingerprint === fingerprint(content)
      ? parsed.data
      : null;
  } catch {
    return null;
  }
}

export type EvidenceSummary = { passed: number; ran: number; total: number };

export function summarizeEvidence(evidence: ExecutionEvidence): EvidenceSummary {
  return {
    passed: evidence.results.filter((result) => result.passed).length,
    ran: evidence.results.length,
    total: evidence.total,
  };
}

/** One line for the review page and logs, e.g. "3 of 4 examples passed". */
export function describeEvidence(evidence: ExecutionEvidence): string {
  if (evidence.status === "compile_error") return "The code did not compile when it was run.";
  if (evidence.status === "missing_function") return "The required function was not defined.";
  const { passed, ran, total } = summarizeEvidence(evidence);
  const base = `${passed} of ${total} example${total === 1 ? "" : "s"} passed`;
  if (evidence.status === "timeout") return `${base}; the run timed out.`;
  if (evidence.status === "crashed") return `${base}; the runner failed.`;
  return ran < total ? `${base} (${ran} run)` : base;
}
