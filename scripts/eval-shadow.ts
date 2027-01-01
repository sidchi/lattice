/**
 * Reports how shadow candidates compare with the live evaluator, from the database in
 * DATABASE_URL. Read-only.
 *
 *   npm run eval:shadow -- --since 2027-01-01 --check
 *
 * See docs/shadow-evaluation.md. All logic is in src/lib/feedback/shadow-cli.ts.
 */
import { createPrismaClient } from "../src/lib/db";
import { parseServerEnv } from "../src/lib/env";
import { runShadowCli } from "../src/lib/feedback/shadow-cli";
import { loadShadowRecords } from "../src/lib/feedback/shadow-report";

runShadowCli(process.argv.slice(2), {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
  load: async (options) => {
    const prisma = createPrismaClient(parseServerEnv(process.env).DATABASE_URL);
    try {
      return await loadShadowRecords(prisma, options);
    } finally {
      await prisma.$disconnect();
    }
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
