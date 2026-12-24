import type { PrismaClient } from "@/generated/prisma/client";

/**
 * Self-service account deletion (roadmap item 18): the "right to erasure" half of account
 * data rights. Export is src/lib/account/export.ts.
 *
 * Deleting the `User` row is the whole operation. Every user-owned table references it with
 * `ON DELETE CASCADE` (practice sessions, and through them answers, feedback, feedback scores
 * and feedback jobs; the feedback budget; review cards), on SQLite and Postgres alike, so
 * there is no application-level list of tables to keep in sync and nothing is left behind if a
 * request dies half way: the delete is one statement in one transaction. `account-data.test.ts`
 * fails if a model that points at `User` is added without `onDelete: Cascade`.
 *
 * What survives on purpose: the question bank, which is shared content and not the user's.
 */

export type AccountDeletion = {
  /** What was removed, for the confirmation shown to the user and for the log. */
  removed: { sessions: number; answers: number; feedback: number; reviewCards: number };
};

/**
 * Deletes the user and everything they own. Returns what was removed, or `null` when there was
 * no such user (already deleted, or a stale session cookie), so a double submit is harmless.
 *
 * The counts and the delete share one transaction, so the summary is exactly what went away
 * even if the user is answering in another tab at that moment.
 */
export async function deleteAccount(
  prisma: PrismaClient,
  userId: string,
): Promise<AccountDeletion | null> {
  return prisma.$transaction(async (tx) => {
    const exists = await tx.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (!exists) return null;

    const [sessions, answers, feedback, reviewCards] = await Promise.all([
      tx.practiceSession.count({ where: { userId } }),
      tx.answer.count({ where: { session: { userId } } }),
      tx.feedback.count({ where: { answer: { session: { userId } } } }),
      tx.reviewCard.count({ where: { userId } }),
    ]);

    // deleteMany, not delete: a concurrent delete of the same user then removes zero rows
    // instead of throwing P2025, and the loser reports the account as already gone.
    const { count } = await tx.user.deleteMany({ where: { id: userId } });
    if (count === 0) return null;

    return { removed: { sessions, answers, feedback, reviewCards } };
  });
}
