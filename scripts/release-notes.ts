/**
 * Prints the CHANGELOG.md section for a release tag, for use as the GitHub release body.
 *
 *   npx tsx scripts/release-notes.ts v1.0.0 > notes.md
 *
 * Exits 1 (with the reason on stderr) when the tag doesn't match package.json's version or
 * the changelog has no dated, non-empty section for it. Run by .github/workflows/release.yml.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { releaseNotesFor } from "../src/lib/release/changelog";

const root = path.resolve(__dirname, "..");
const tag = process.argv[2] ?? "";

try {
  const changelog = readFileSync(path.join(root, "CHANGELOG.md"), "utf8");
  const { version } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as {
    version: string;
  };
  process.stdout.write(`${releaseNotesFor(tag, changelog, version)}\n`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
