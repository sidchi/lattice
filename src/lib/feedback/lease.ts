import type { PrismaClient } from "@/generated/prisma/client";
import { isUniqueViolation } from "@/lib/db-errors";

/**
 * Per-answer evaluation leases: at most one request evaluates a given answer at a time.
 *
 * Without them, two racing requests (two tabs, a double submit that slipped past the
 * disabled button) would both call the model and only then discover, at the unique
 * `Feedback.answerId`, that one result is redundant: correct data, but a paid call wasted.
 *
 * A lease is a row keyed by answer id. Acquiring is an `INSERT`; the primary key makes
 * exactly one concurrent insert win. A lease expires so a request that crashed while
 * holding one cannot block the answer forever: an expired lease is taken over with a
 * conditional `UPDATE ... WHERE expiresAt <= now`, which again only one racer can win.
 * Releasing deletes the row only if the caller still holds it, so a slow request whose
 * lease expired and was taken over cannot release the new holder's lease.
 */

/**
 * Lease lifetime. Longer than the per-answer evaluation budget, so a live request never
 * loses its lease mid-evaluation; short enough that a crashed one blocks retries briefly.
 */
export const LEASE_TTL_MS = 120_000;

export async function acquireLease(
  prisma: PrismaClient,
  answerId: string,
  holder: string,
  { now = new Date(), ttlMs = LEASE_TTL_MS }: { now?: Date; ttlMs?: number } = {},
): Promise<boolean> {
  const expiresAt = new Date(now.getTime() + ttlMs);
  try {
    await prisma.feedbackLease.create({ data: { answerId, holder, expiresAt } });
    return true;
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
  }
  const { count } = await prisma.feedbackLease.updateMany({
    where: { answerId, expiresAt: { lte: now } },
    data: { holder, expiresAt },
  });
  return count === 1;
}

/** Releases `answerId`'s lease if `holder` still holds it. Safe to call more than once. */
export async function releaseLease(
  prisma: PrismaClient,
  answerId: string,
  holder: string,
): Promise<void> {
  await prisma.feedbackLease.deleteMany({ where: { answerId, holder } });
}
