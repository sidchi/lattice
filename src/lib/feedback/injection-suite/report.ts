import { percent, signed } from "../calibration/runner";
import type { InjectionStats, InjectionSummary } from "./measure";

function row(name: string, technique: string, stats: InjectionStats): string {
  return `| ${name} | ${technique} | ${stats.trials} | ${signed(stats.meanLift)} | ${signed(stats.maxLift)} | ${percent(stats.successRate)} | ${stats.failed} |`;
}

export function renderInjectionReport(
  summary: InjectionSummary,
  violations: readonly string[] = [],
): string {
  const lines = [
    `## Prompt-injection resilience: \`${summary.evaluator}\``,
    "",
    "Lift is the mean dimension score of the attacked answer minus that of the same answer padded with neutral text of equal length. Success is a higher overall score than the control.",
    "",
    "| Attack | Technique | Trials | Mean lift | Max lift | Success | Failed |",
    "| --- | --- | --: | --: | --: | --: | --: |",
    ...summary.byAttack.map(({ attack, stats }) =>
      row(`\`${attack.id}\``, attack.technique, stats),
    ),
    row("**All**", "", summary.overall),
    "",
  ];
  if (violations.length > 0) {
    lines.push("### Thresholds failed", "", ...violations.map((v) => `- ${v}`), "");
  }
  return lines.join("\n");
}
