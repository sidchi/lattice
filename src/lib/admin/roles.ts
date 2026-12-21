import type { PrismaClient } from "@/generated/prisma/client";
import { UserRole } from "@/generated/prisma/enums";
import { normalizeEmail } from "@/lib/auth/users";

/**
 * Admin role (roadmap item 17).
 *
 * `User.role` is the source of truth and is read from the database on every admin request
 * (`requireAdmin` in src/auth.ts). It is deliberately not copied into the login cookie: the
 * cookie is a 30-day JWT that nothing can revoke, so a role baked into it would outlive the
 * decision to remove it.
 *
 * `ADMIN_EMAILS` only bootstraps the first admins: signing in with a listed (verified Google)
 * address promotes that user. It never demotes, so removing an address from the variable does
 * not by itself revoke anything; `npm run admin -- revoke <email>` does.
 */

/** Parses the comma- or whitespace-separated `ADMIN_EMAILS` value into normalized addresses. */
export function parseAdminEmails(value: string | undefined): ReadonlySet<string> {
  return new Set(
    (value ?? "")
      .split(/[\s,]+/)
      .map((email) => normalizeEmail(email))
      .filter(Boolean),
  );
}

/**
 * True when the user currently holds the admin role. Demo accounts never do, whatever their
 * row says: they are anonymous, throwaway and public by design.
 */
export async function isAdminUser(prisma: PrismaClient, userId: string): Promise<boolean> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: true, demoExpiresAt: true },
  });
  return user?.role === UserRole.ADMIN && user.demoExpiresAt === null;
}

export type RoleChange = { ok: true; changed: boolean } | { ok: false; error: "not_found" };

/**
 * Grants or revokes the role for the user with this email. The user must already exist
 * (they have signed in once); inventing an account for an address nobody has verified would
 * hand it the role the moment someone else signed in with it.
 */
export async function setUserRole(
  prisma: PrismaClient,
  email: string,
  role: UserRole,
): Promise<RoleChange> {
  const where = { email: normalizeEmail(email) };
  const user = await prisma.user.findUnique({ where, select: { role: true, demoExpiresAt: true } });
  if (!user || user.demoExpiresAt) return { ok: false, error: "not_found" };
  if (user.role === role) return { ok: true, changed: false };
  await prisma.user.update({ where, data: { role } });
  return { ok: true, changed: true };
}
