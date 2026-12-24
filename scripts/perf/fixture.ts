/**
 * Builds the data Lighthouse measures: the real question bank and one signed-in user with a
 * realistic history (30 sessions, scored by two evaluators), so `/history` and `/dashboard`
 * are measured populated rather than in their empty state. Writes the user's session cookie
 * to PERF_COOKIE_FILE for lighthouserc.cjs. Synthetic data only.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";

import Database from "better-sqlite3";
import { encode } from "next-auth/jwt";

import { createPrismaUserStore } from "../../src/lib/auth/prisma-user-store";
import { createPrismaClient } from "../../src/lib/db";
import { seedQuestionBank } from "../../src/lib/seed/seed";
import { readMigrations } from "../../src/test/db";
import { createPracticeHistory } from "../../src/test/practice-history";

import { PERF_COOKIE_FILE, PERF_DATABASE_FILE, PERF_NEXTAUTH_SECRET, PERF_STATE_DIR } from "./env";

/** NextAuth v4's cookie name over plain HTTP. */
const SESSION_COOKIE = "next-auth.session-token";
const HISTORY_SESSIONS = 30;

export async function prepareFixture(): Promise<void> {
  // The path is fixed by ./env.ts, so this can only ever delete the perf scratch directory.
  rmSync(PERF_STATE_DIR, { recursive: true, force: true });
  mkdirSync(PERF_STATE_DIR, { recursive: true });

  const raw = new Database(PERF_DATABASE_FILE);
  try {
    for (const sql of readMigrations()) raw.exec(sql);
  } finally {
    raw.close();
  }

  const prisma = createPrismaClient(`file:${PERF_DATABASE_FILE}`);
  try {
    await seedQuestionBank(prisma);
    const user = await createPrismaUserStore(prisma).upsertFromIdentity({
      email: "perf@example.com",
      name: "Perf Sample",
      image: null,
    });
    await createPracticeHistory(prisma, user.id, HISTORY_SESSIONS, new Date());

    const token = await encode({
      secret: PERF_NEXTAUTH_SECRET,
      token: { sub: user.id, email: user.email, name: "Perf Sample", picture: null },
    });
    writeFileSync(PERF_COOKIE_FILE, `${SESSION_COOKIE}=${token}`);
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  prepareFixture().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
