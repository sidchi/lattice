import { Prisma, type PrismaClient } from "@/generated/prisma/client";

import { normalizeEmail, type UserStore } from "./users";

const userSelect = { id: true, email: true, name: true, image: true } as const;

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

/**
 * {@link UserStore} backed by the `User` table, keyed on the unique email so concurrent first
 * sign-ins (two tabs, a retried OAuth callback) can't create duplicates.
 *
 * Prisma's `upsert` is a read followed by a write unless it can use the database's native
 * `ON CONFLICT`, so two first sign-ins racing on Postgres can both miss the read and one
 * insert fails on the unique index. (SQLite never shows this: it serializes writers.) The
 * loser retries once, and the retry finds the row and updates it.
 */
export function createPrismaUserStore(prisma: PrismaClient): UserStore {
  return {
    async upsertFromIdentity(identity) {
      const email = normalizeEmail(identity.email);
      // `undefined` leaves a column untouched on update, so a provider that stops sending an
      // avatar does not wipe the one we have.
      const profile = { name: identity.name ?? undefined, image: identity.image ?? undefined };
      const upsert = () =>
        prisma.user.upsert({
          where: { email },
          create: { email, ...profile },
          update: profile,
          select: userSelect,
        });
      try {
        return await upsert();
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        return upsert();
      }
    },
  };
}
