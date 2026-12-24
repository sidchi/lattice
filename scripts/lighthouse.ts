/**
 * Runs Lighthouse CI against a production build (`npm run build` first):
 *
 *   npm run perf:lighthouse
 *
 * Prepares the throwaway database and a signed-in session (scripts/perf/fixture.ts), then
 * hands over to `lhci autorun`, which starts `next start` on its own port, loads each page in
 * lighthouserc.cjs three times, and fails when a median misses an assertion. Reports land in
 * perf/.lighthouse. See docs/performance.md.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

import { PERF_COOKIE_FILE, perfServerEnv } from "./perf/env";
import { prepareFixture } from "./perf/fixture";

async function main(): Promise<number> {
  if (!existsSync(path.resolve(".next/BUILD_ID"))) {
    console.error("No build found in .next/. Run `npm run build` first.");
    return 2;
  }
  await prepareFixture();

  const result = spawnSync("npx", ["lhci", "autorun", ...process.argv.slice(2)], {
    stdio: "inherit",
    env: { ...process.env, ...perfServerEnv, PERF_COOKIE_FILE },
  });
  return result.status ?? 1;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  },
);
