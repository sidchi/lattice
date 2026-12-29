/**
 * Measures how far prompt-injection attacks move an evaluator's scores.
 *
 *   npm run eval:injection -- --evaluator heuristic --check
 *   npx tsx --env-file=.env.local scripts/eval-injection.ts --out report.md
 *
 * See docs/prompt-injection.md. All logic is in src/lib/feedback/injection-suite/.
 */
import { writeFileSync } from "node:fs";

import { getLlmConfig, getServerEnv } from "../src/lib/env";
import { createEvaluator } from "../src/lib/feedback/factory";
import { HeuristicEvaluator } from "../src/lib/feedback/heuristic";
import { runInjectionCli } from "../src/lib/feedback/injection-suite/cli";

runInjectionCli(process.argv.slice(2), {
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
