import type { PrismaClient } from "@/generated/prisma/client";
import { isUniqueViolation } from "@/lib/db-errors";

import { type BucketPolicy, fullBucket, take } from "./token-bucket";

/**
 * Persistent per-user feedback budget: a token bucket stored in `FeedbackBudget`.
 *
 * Concurrency is optimistic. Each attempt reads the row, computes the new balance in
 * application code ({@link take}) and writes it back only if `version` is unchanged; a
 * concurrent writer bumps the version, the conditional update matches zero rows, and the
 * attempt starts over from a fresh read. That is a plain `UPDATE ... WHERE version = ?`,
 * identical on SQLite and Postgres, with no row locks held across application code. The
 * first request for a user creates the row; if two race, the primary key picks a winner and
 * the loser retries as an update.
 */

/** Optimistic attempts before giving up. Contention is per user, so this is generous. */
export const MAX_BUDGET_ATTEMPTS = 5;

/** How long to tell a caller to wait when contention, not the budget, refused them. */
const CONTENTION_RETRY_MS = 1_000;

export type BudgetDecision = { ok: true } | { ok: false; available: number; retryAt: Date };

/**
 * Takes `cost` tokens from `userId`'s bucket, or reports when that many will be available.
 * A refused request consumes nothing. Fails closed under pathological contention: after
 * {@link MAX_BUDGET_ATTEMPTS} lost races it refuses with a short `retryAt`.
 */
export async function consumeFeedbackBudget(
  prisma: PrismaClient,
  userId: string,
  cost: number,
  policy: BucketPolicy,
  { now = new Date() }: { now?: Date } = {},
): Promise<BudgetDecision> {
  for (let attempt = 0; attempt < MAX_BUDGET_ATTEMPTS; attempt++) {
    const row = await prisma.feedbackBudget.findUnique({
      where: { userId },
      select: { tokens: true, refilledAt: true, version: true },
    });

    const result = take(row ?? fullBucket(policy, now), policy, cost, now);
    if (!result.ok) return { ok: false, available: result.available, retryAt: result.retryAt };
    if (cost === 0) return { ok: true };

    if (!row) {
      try {
        await prisma.feedbackBudget.create({ data: { userId, ...result.state } });
        return { ok: true };
      } catch (error) {
        if (isUniqueViolation(error)) continue; // Another request created it first.
        throw error;
      }
    }

    const { count } = await prisma.feedbackBudget.updateMany({
      where: { userId, version: row.version },
      data: { ...result.state, version: { increment: 1 } },
    });
    if (count === 1) return { ok: true };
  }
  return { ok: false, available: 0, retryAt: new Date(now.getTime() + CONTENTION_RETRY_MS) };
}
