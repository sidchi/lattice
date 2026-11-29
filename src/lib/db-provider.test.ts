// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  databaseProvider,
  PRISMA_PATHS,
  toPostgresSchema,
  UnsupportedDatabaseUrlError,
} from "./db-provider";

const root = path.resolve(__dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

describe("databaseProvider", () => {
  it.each([
    ["file:./dev.db", "sqlite"],
    ["file:/tmp/x.db", "sqlite"],
    ["postgresql://app:pw@db:5432/lattice?sslmode=require", "postgresql"],
    ["postgres://app@localhost/lattice", "postgresql"],
    ["POSTGRES://APP@LOCALHOST/LATTICE", "postgresql"],
  ])("maps %s to %s", (url, provider) => {
    expect(databaseProvider(url)).toBe(provider);
  });

  it.each(["mysql://root:hunter2@db/lattice", "./dev.db", "", "postgresql:/missing-slashes"])(
    "rejects %j without echoing credentials",
    (url) => {
      expect(() => databaseProvider(url)).toThrow(UnsupportedDatabaseUrlError);
      try {
        databaseProvider(url);
      } catch (error) {
        expect(String(error)).not.toContain("hunter2");
      }
    },
  );
});

describe("toPostgresSchema", () => {
  const sqlite = read(PRISMA_PATHS.sqlite.schema);

  it("swaps only the provider and the generator's relative output path", () => {
    const postgres = toPostgresSchema(sqlite);
    expect(postgres).toContain('provider = "postgresql"');
    expect(postgres).toContain('output   = "../../src/generated/prisma"');
    expect(postgres).not.toContain('provider = "sqlite"');
    // Everything from the first model on is byte-for-byte the same.
    const models = (schema: string) => schema.slice(schema.indexOf("\nenum "));
    expect(models(postgres)).toBe(models(sqlite));
  });

  it("refuses a source schema it doesn't recognize", () => {
    expect(() => toPostgresSchema(sqlite.replace('"sqlite"', '"mysql"'))).toThrow(/provider/);
    expect(() => toPostgresSchema(sqlite.replace("../src/generated", "../gen"))).toThrow(/output/);
  });

  it("matches the committed Postgres schema (run `npm run db:sync-postgres` if not)", () => {
    expect(read(PRISMA_PATHS.postgresql.schema)).toBe(toPostgresSchema(sqlite));
  });
});

describe("committed migrations", () => {
  const migrationNames = (dir: string) =>
    readFileSync(path.join(root, dir, "migration_lock.toml"), "utf8");

  it("are locked to the right provider in each directory", () => {
    expect(migrationNames(PRISMA_PATHS.sqlite.migrations)).toContain('provider = "sqlite"');
    expect(migrationNames(PRISMA_PATHS.postgresql.migrations)).toContain('provider = "postgresql"');
  });
});
