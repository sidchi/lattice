/**
 * Writes prisma/postgres/schema.prisma from prisma/schema.prisma.
 *
 *   npm run db:sync-postgres            # rewrite the Postgres schema
 *   npm run db:sync-postgres -- --check # exit 1 if it is out of date (CI)
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { PRISMA_PATHS, toPostgresSchema } from "../src/lib/db-provider";

const root = path.resolve(__dirname, "..");
const source = path.join(root, PRISMA_PATHS.sqlite.schema);
const target = path.join(root, PRISMA_PATHS.postgresql.schema);

const expected = toPostgresSchema(readFileSync(source, "utf8"));
const actual = existsSync(target) ? readFileSync(target, "utf8") : "";

if (process.argv.includes("--check")) {
  if (actual !== expected) {
    console.error(
      `${PRISMA_PATHS.postgresql.schema} is out of date. Run \`npm run db:sync-postgres\`, then add a Postgres migration.`,
    );
    process.exitCode = 1;
  }
} else if (actual !== expected) {
  writeFileSync(target, expected);
  process.stdout.write(`Wrote ${PRISMA_PATHS.postgresql.schema}\n`);
} else {
  process.stdout.write(`${PRISMA_PATHS.postgresql.schema} is up to date\n`);
}
