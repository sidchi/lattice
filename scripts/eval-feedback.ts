/**
 * Measures how closely an answer evaluator agrees with the hand-graded golden set.
 *
 *   npm run eval:feedback -- --evaluator heuristic --check
 *   npx tsx --env-file=.env.local scripts/eval-feedback.ts --min-within-one 0.85
 *
 * See docs/feedback-calibration.md. All logic is in src/lib/feedback/calibration/cli.ts.
 */
import { writeFileSync } from "node:fs";

import { getLlmConfig, getServerEnv } from "../src/lib/env";
import { runCli } from "../src/lib/feedback/calibration/cli";
import { createEvaluator } from "../src/lib/feedback/factory";
import { HeuristicEvaluator } from "../src/lib/feedback/heuristic";

runCli(process.argv.slice(2), {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
  writeFile: (path, contents) => writeFileSync(path, contents),
  createEvaluator: (kind) => {
    if (kind === "heuristic") return new HeuristicEvaluator();
    const config = getLlmConfig(getServerEnv());
    if (!config) {
      process.stderr.write("No LLM provider configured (LLM_*); using the offline heuristic.\n");
    }
    return createEvaluator(config);
  },
}).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(error);
    process.exitCode = 2;
  },
);
