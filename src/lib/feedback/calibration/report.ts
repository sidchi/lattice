import type { AgreementStats } from "./metrics";
import { type CalibrationSummary, type CaseResult, fixed, percent, signed } from "./runner";

/** Renders a run as GitHub-flavoured Markdown: for terminals, PR comments and CI job summaries. */

const CATEGORY_LABELS = {
  SYSTEM_DESIGN: "System design",
  BEHAVIORAL: "Behavioral",
  CODING: "Coding",
} as const;

function statsRow(name: string, stats: AgreementStats): string {
  if (stats.n === 0) return `| ${name} | 0 | n/a | n/a | n/a | n/a | n/a |`;
  return `| ${name} | ${stats.n} | ${percent(stats.exact)} | ${percent(stats.withinOne)} | ${fixed(stats.mae)} | ${signed(stats.bias)} | ${fixed(stats.qwk)} |`;
}

const STATS_HEADER = [
  "|  | n | Exact | Within 1 | MAE | Bias | QWK |",
  "| --- | --: | --: | --: | --: | --: | --: |",
];

export function renderMarkdown(
  summary: CalibrationSummary,
  results: readonly CaseResult[],
  { grader, violations = [] }: { grader: string; violations?: readonly string[] },
): string {
  const lines: string[] = [];
  lines.push(`## Feedback calibration: \`${summary.evaluator}\``, "");
  lines.push(
    `${summary.cases} golden cases, ${summary.failures.length} failed. Reference grades: ${grader}`,
    "",
    "Bias is evaluator minus reference: positive means lenient. QWK is quadratic weighted kappa (1 = perfect, 0 = chance).",
    "",
  );

  lines.push(...STATS_HEADER);
  lines.push(statsRow("**All dimensions**", summary.dimensions));
  lines.push(statsRow("**Overall score**", summary.overall));
  for (const { category, stats } of summary.byCategory) {
    lines.push(statsRow(CATEGORY_LABELS[category], stats));
  }
  lines.push("");

  lines.push("### By dimension", "", ...STATS_HEADER);
  for (const { label, stats } of summary.byDimension) lines.push(statsRow(label, stats));
  lines.push("");

  lines.push("### Cases", "", "| Case | Overall (ref → evaluator) | Note |", "| --- | --- | --- |");
  for (const result of results) {
    const scores =
      result.status === "ok"
        ? `${result.overall.expected} → ${result.overall.actual}`
        : `failed: ${result.error.replaceAll("|", "\\|").split("\n")[0]}`;
    lines.push(`| \`${result.id}\` | ${scores} | ${result.label} |`);
  }
  lines.push("");

  if (summary.largestMisses.length > 0) {
    lines.push("### Largest disagreements", "");
    for (const miss of summary.largestMisses) {
      lines.push(
        `- \`${miss.caseId}\` ${miss.dimension}: reference ${miss.expected}, evaluator ${miss.actual}`,
      );
    }
    lines.push("");
  }

  if (violations.length > 0) {
    lines.push("### Thresholds failed", "", ...violations.map((v) => `- ${v}`), "");
  }
  return lines.join("\n");
}
