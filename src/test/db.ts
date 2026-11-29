import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import Database from "better-sqlite3";
import pg from "pg";

import type { PrismaClient } from "@/generated/prisma/client";
import { createPrismaClient } from "@/lib/db";
import { type DatabaseProvider, databaseProvider, PRISMA_PATHS } from "@/lib/db-provider";

const ROOT = path.resolve(__dirname, "../..");

/** Every committed migration for `provider`, oldest first, as `prisma migrate deploy` applies them. */
export function readMigrations(provider: DatabaseProvider = "sqlite"): string[] {
  const dir = path.join(ROOT, PRISMA_PATHS[provider].migrations);
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .map((name) => readFileSync(path.join(dir, name, "migration.sql"), "utf8"));
}

/**
 * Which database the suite runs against. SQLite by default (no setup, one file per test).
 * Set TEST_DATABASE_URL to a Postgres server to run the same tests on Postgres; the Prisma
 * client must then be generated for Postgres too (CI's `postgres` job does both).
 */
export function testDatabaseProvider(): DatabaseProvider {
  const url = process.env.TEST_DATABASE_URL;
  return url ? databaseProvider(url) : "sqlite";
}

export type TestDatabase = {
  prisma: PrismaClient;
  provider: DatabaseProvider;
  /** Postgres only: the schema this database lives in (for information_schema queries). */
  schema?: string;
  /** Disconnects and deletes the database (the SQLite file, or the Postgres schema). */
  dispose: () => Promise<void>;
};

/**
 * A throwaway database with the committed migrations applied, so tests exercise the real
 * schema (constraints, cascades, indexes) rather than a mock. Each call is isolated: a fresh
 * SQLite file, or a fresh schema on the Postgres server, which lets test files run in
 * parallel against one server.
 */
export async function createTestDatabase(): Promise<TestDatabase> {
  return testDatabaseProvider() === "postgresql"
    ? createPostgresTestDatabase(process.env.TEST_DATABASE_URL!)
    : createSqliteTestDatabase();
}

function createSqliteTestDatabase(): TestDatabase {
  const dir = mkdtempSync(path.join(tmpdir(), "lattice-test-"));
  const file = path.join(dir, "test.db");

  const raw = new Database(file);
  try {
    for (const sql of readMigrations("sqlite")) raw.exec(sql);
  } finally {
    raw.close();
  }

  const prisma = createPrismaClient(`file:${file}`);
  return {
    prisma,
    provider: "sqlite",
    dispose: async () => {
      await prisma.$disconnect();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function withClient<T>(url: string, run: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

async function createPostgresTestDatabase(url: string): Promise<TestDatabase> {
  // Generated, so safe to interpolate; quoted anyway.
  const schema = `test_${randomUUID().replaceAll("-", "")}`;
  await withClient(url, async (client) => {
    await client.query(`CREATE SCHEMA "${schema}"`);
    // Migrations use unqualified names, so point them (tables and enum types) at the schema.
    await client.query(`SET search_path TO "${schema}"`);
    for (const sql of readMigrations("postgresql")) await client.query(sql);
  });

  const prisma = createPrismaClient(url, { schema });
  return {
    prisma,
    provider: "postgresql",
    schema,
    dispose: async () => {
      await prisma.$disconnect();
      await withClient(url, (client) => client.query(`DROP SCHEMA "${schema}" CASCADE`));
    },
  };
}
