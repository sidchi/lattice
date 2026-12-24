/**
 * Fails when a route's first-load JavaScript or CSS (gzipped) exceeds the budget in
 * perf/budgets.json. Run after `npm run build`:
 *
 *   npm run perf:bundle              # table on stdout, exit 1 when over budget
 *   npm run perf:bundle -- --summary # same table, for appending to $GITHUB_STEP_SUMMARY
 *
 * See docs/performance.md.
 */
import { existsSync } from "node:fs";
import path from "node:path";

import { loadBudgets } from "../src/lib/perf/budgets";
import { checkBudgets, formatReport, measureBuild, staleOverrides } from "../src/lib/perf/bundle";

const buildDir = path.resolve(process.cwd(), ".next");

function main(): number {
  if (!existsSync(path.join(buildDir, "app-build-manifest.json"))) {
    console.error("No build found in .next/. Run `npm run build` first.");
    return 2;
  }

  const budgets = loadBudgets().bundle;
  const sizes = measureBuild(buildDir);
  const rows = checkBudgets(sizes, budgets);
  const stale = staleOverrides(sizes, budgets);

  process.stdout.write(formatReport(rows));
  const over = rows.filter((row) => !row.ok);
  for (const row of over) {
    console.error(
      `\n${row.route} is over budget. Largest files: ${row.files.slice(-3).join(", ")}. ` +
        `Fix the regression, or raise the budget in perf/budgets.json in the same PR and say why.`,
    );
  }
  for (const route of stale) {
    console.error(`\nperf/budgets.json overrides "${route}", which is not a route in this build.`);
  }
  return over.length > 0 || stale.length > 0 ? 1 : 0;
}

process.exitCode = main();
