import { getServerSession, type NextAuthOptions } from "next-auth";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";

import { isAdminUser, parseAdminEmails } from "@/lib/admin/roles";
import { buildAuthOptions } from "@/lib/auth/options";
import { signInUrl } from "@/lib/auth/paths";
import { createPrismaUserStore } from "@/lib/auth/prisma-user-store";
import { getPrisma } from "@/lib/db";
import { createPrismaDemoAccounts } from "@/lib/demo/accounts";
import { getAuthConfig, getServerEnv } from "@/lib/env";

/** The signed-in user, as exposed by the session callback. */
export type SessionUser = {
  id: string;
  email: string;
  name: string | null;
  image: string | null;
  /** Set for demo accounts only: when the account and its data are deleted. */
  demoExpiresAt: Date | null;
};

/** How visitors can sign in on this deployment. */
export type SignInMethods = { google: boolean; demo: boolean };

let cached: NextAuthOptions | null | undefined;
let methods: SignInMethods = { google: false, demo: false };

/**
 * NextAuth options for this deployment, or `null` when sign-in is not configured. Built on
 * first use rather than at import time so `next build` never needs OAuth secrets.
 */
export function getAuthOptions(): NextAuthOptions | null {
  if (cached === undefined) {
    const config = getAuthConfig(getServerEnv());
    methods = { google: Boolean(config?.google), demo: Boolean(config?.demo) };
    cached = config
      ? buildAuthOptions(config, {
          users: createPrismaUserStore(getPrisma(), {
            adminEmails: parseAdminEmails(getServerEnv().ADMIN_EMAILS),
          }),
          demo: createPrismaDemoAccounts(getPrisma()),
        })
      : null;
  }
  return cached;
}

/** True when any sign-in method (Google or demo mode) is configured for this deployment. */
export function isAuthEnabled(): boolean {
  return getAuthOptions() !== null;
}

/** Which sign-in methods the sign-in page should offer. */
export function getSignInMethods(): SignInMethods {
  getAuthOptions();
  return methods;
}

/** The current user in a server component, route handler or server action, or `null`. */
export async function getCurrentUser(): Promise<SessionUser | null> {
  // Opt the caller into dynamic rendering even when auth is off. Otherwise `next build` would
  // prerender "signed out" (and its redirect) into a static page.
  await connection();
  const options = getAuthOptions();
  if (!options) return null;
  const session = await getServerSession(options);
  const user = session?.user;
  if (!user?.id) return null;
  // The JWT outlives the account: after deletion (or a demo purge) another browser still holds
  // a valid cookie. One primary-key lookup makes such a cookie read as signed out everywhere,
  // instead of letting it reach writes that would fail on the missing user's foreign key.
  const exists = await getPrisma().user.findUnique({
    where: { id: user.id },
    select: { id: true },
  });
  if (!exists) return null;
  return {
    id: user.id,
    email: user.email,
    name: user.name ?? null,
    image: user.image ?? null,
    demoExpiresAt: user.demoExpiresAt ? new Date(user.demoExpiresAt) : null,
  };
}

/**
 * The current user, or a redirect to sign-in that returns to `returnTo`. This is the real
 * authorization check for protected pages; middleware only provides the early redirect.
 */
export async function requireUser(returnTo: string): Promise<SessionUser> {
  const user = await getCurrentUser();
  if (!user) redirect(signInUrl(returnTo));
  return user;
}

/**
 * The current user if they hold the admin role, a redirect to sign-in if nobody is signed in,
 * and a 404 for everyone else, so the admin area's existence is not confirmed to non-admins.
 * The role is read from the database on every call (see src/lib/admin/roles.ts).
 */
export async function requireAdmin(returnTo: string): Promise<SessionUser> {
  const user = await requireUser(returnTo);
  if (!(await isAdminUser(getPrisma(), user.id))) notFound();
  return user;
}
