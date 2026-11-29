/**
 * Which database a connection string points at, and how the Postgres Prisma schema is
 * derived from the canonical SQLite one.
 *
 * Has no imports, so `prisma.config.ts`, the schema sync script, the app and the Edge
 * runtime can all share it.
 */

export type DatabaseProvider = "sqlite" | "postgresql";

/** Development fallback, matching prisma.config.ts and .env.example. */
export const DEFAULT_DATABASE_URL = "file:./dev.db";

export class UnsupportedDatabaseUrlError extends Error {
  constructor(url: string) {
    // Never echo the URL itself: it usually carries a password.
    const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1] ?? "(none)";
    super(
      `Unsupported DATABASE_URL scheme "${scheme}". Use file:<path> for SQLite or postgres(ql)://… for Postgres.`,
    );
    this.name = "UnsupportedDatabaseUrlError";
  }
}

/** Maps a connection string to its Prisma provider by scheme. Throws on anything else. */
export function databaseProvider(url: string): DatabaseProvider {
  if (/^file:/i.test(url)) return "sqlite";
  if (/^postgres(ql)?:\/\//i.test(url)) return "postgresql";
  throw new UnsupportedDatabaseUrlError(url);
}

/** Where the Prisma CLI finds the schema and migrations for each provider. */
export const PRISMA_PATHS: Record<DatabaseProvider, { schema: string; migrations: string }> = {
  sqlite: { schema: "prisma/schema.prisma", migrations: "prisma/migrations" },
  postgresql: {
    schema: "prisma/postgres/schema.prisma",
    migrations: "prisma/postgres/migrations",
  },
};

const GENERATED_HEADER = `// GENERATED FILE: do not edit. Source: prisma/schema.prisma.
// Regenerate with \`npm run db:sync-postgres\`; CI fails if this file is out of date.
//
// Identical models, Postgres datasource. Postgres migrations live next to this file in
// prisma/postgres/migrations.

`;

/**
 * Derives the Postgres schema from the canonical SQLite schema. Models are shared verbatim;
 * only the datasource provider and the generator's relative output path change (this file
 * lives one directory deeper). Throws if the source no longer has the shape this expects,
 * so a schema refactor can't silently produce a wrong Postgres schema.
 */
export function toPostgresSchema(sqliteSchema: string): string {
  const provider = /(datasource\s+db\s*\{[^}]*?provider\s*=\s*)"sqlite"/;
  const output = /(generator\s+client\s*\{[^}]*?output\s*=\s*)"\.\.\/src\/generated\/prisma"/;
  if (!provider.test(sqliteSchema)) {
    throw new Error('prisma/schema.prisma: expected `provider = "sqlite"` in datasource db');
  }
  if (!output.test(sqliteSchema)) {
    throw new Error(
      'prisma/schema.prisma: expected `output = "../src/generated/prisma"` in generator client',
    );
  }
  return (
    GENERATED_HEADER +
    sqliteSchema
      .replace(provider, '$1"postgresql"')
      .replace(output, '$1"../../src/generated/prisma"')
  );
}
