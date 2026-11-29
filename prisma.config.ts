import { existsSync } from "node:fs";

import { defineConfig } from "prisma/config";

import { DEFAULT_DATABASE_URL, databaseProvider, PRISMA_PATHS } from "./src/lib/db-provider";

// The Prisma CLI does not read .env files on its own (Prisma 7). Load the same files
// Next.js does, most specific first; variables already set in the shell win.
for (const file of [".env.local", ".env"]) {
  if (existsSync(file)) process.loadEnvFile(file);
}

// The CLI (migrate, seed, studio) prefers DIRECT_URL: managed Postgres hosts hand out a
// pooled URL for the app and a direct one for migrations, which need session-level features
// (advisory locks) that transaction-mode poolers such as PgBouncer don't provide.
const url = process.env.DIRECT_URL || process.env.DATABASE_URL || DEFAULT_DATABASE_URL;

// The connection string picks the schema, so `prisma generate` builds a client for the
// database this environment actually uses, and `migrate deploy` applies that provider's
// migrations. See "Production" in the README.
const paths = PRISMA_PATHS[databaseProvider(url)];

export default defineConfig({
  schema: paths.schema,
  migrations: {
    path: paths.migrations,
    seed: "tsx prisma/seed.ts",
  },
  datasource: { url },
});
