import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { PrismaPg } from "@prisma/adapter-pg";

import { Prisma, PrismaClient } from "@/generated/prisma/client";

import { DEFAULT_DATABASE_URL, databaseProvider } from "./db-provider";
import { getServerEnv } from "./env";
import { observeQueries, QUERY_EVENT_LOG } from "./observability/database";

export { DEFAULT_DATABASE_URL } from "./db-provider";

/**
 * Connections per server instance. On serverless hosts every warm instance holds its own
 * pool, so this stays small and production points `DATABASE_URL` at a connection pooler
 * (PgBouncer, Neon's or Supabase's pooled endpoint) that multiplexes them. See
 * docs/production.md.
 */
export const POSTGRES_POOL_MAX = 5;

export type CreatePrismaClientOptions = {
  /** Postgres only: the schema (namespace) queries run against. Tests use one per database. */
  schema?: string;
};

/**
 * Creates a Prisma client for `url`, choosing the driver adapter from its scheme:
 * better-sqlite3 for `file:` URLs, node-postgres for `postgres://`. Prisma 7 has no bundled
 * query engine; the adapter is the database driver.
 *
 * The generated client is built for one provider (`prisma generate` reads the schema that
 * DATABASE_URL selects, see prisma.config.ts). A mismatch is rethrown with the fix, because
 * Prisma's own message doesn't say how this project picks the provider.
 */
export function createPrismaClient(
  url: string = DEFAULT_DATABASE_URL,
  options: CreatePrismaClientOptions = {},
): PrismaClient {
  const provider = databaseProvider(url);
  const adapter =
    provider === "sqlite"
      ? new PrismaBetterSqlite3({ url })
      : new PrismaPg(
          { connectionString: url, max: POSTGRES_POOL_MAX },
          options.schema ? { schema: options.schema } : undefined,
        );
  try {
    // Query events feed tracing and the per-request query count (src/lib/observability).
    return observeQueries(new PrismaClient({ adapter, log: [...QUERY_EVENT_LOG] }));
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientInitializationError &&
      /not compatible/.test(error.message)
    ) {
      throw new Error(
        `The generated Prisma client does not match DATABASE_URL (${provider}). Run \`npm run db:generate\` with the same DATABASE_URL the app uses.`,
        { cause: error },
      );
    }
    throw error;
  }
}

const globalForPrisma = globalThis as typeof globalThis & { prisma?: PrismaClient };

/**
 * Shared client for the app: one per process, so one connection pool per server instance.
 * Cached on globalThis rather than in a module variable so Next.js hot reloads in
 * development, which re-evaluate this module, reuse it instead of leaking a pool per edit.
 */
export function getPrisma(): PrismaClient {
  globalForPrisma.prisma ??= createPrismaClient(getServerEnv().DATABASE_URL);
  return globalForPrisma.prisma;
}
