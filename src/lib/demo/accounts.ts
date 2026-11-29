import { randomUUID } from "node:crypto";

import type { PrismaClient } from "@/generated/prisma/client";

/**
 * Demo mode (roadmap item 9): a visitor clicks "Try the demo" and gets a fresh, private
 * account with no sign-in. Every demo account is its own `User` row, so the rest of the app
 * (ownership checks, history, feedback) needs no special cases, and one visitor can never see
 * or change another's answers. Accounts expire and are purged with everything they own.
 */

/** How long a demo account lives. Its session cookie stops working at the same moment. */
export const DEMO_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Soft cap on live demo accounts, so a script hammering "Try the demo" can't grow the
 * database without bound between purges. Soft because the check and the insert are not
 * atomic: a burst of concurrent starts can overshoot it by the size of the burst.
 */
export const DEMO_MAX_ACTIVE_USERS = 1000;

/**
 * `.invalid` is reserved (RFC 2606) and can never be a real mailbox, so a demo account's email
 * can't collide with a verified Google email, and demo rows are easy to spot in the database.
 */
export const DEMO_EMAIL_DOMAIN = "demo.lattice.invalid";
export const DEMO_USER_NAME = "Demo candidate";

export type DemoAccount = {
  id: string;
  email: string;
  name: string;
  expiresAt: Date;
};

/** Raised when {@link DEMO_MAX_ACTIVE_USERS} live demo accounts already exist. */
export class DemoCapacityError extends Error {
  constructor() {
    super("Demo capacity reached");
    this.name = "DemoCapacityError";
  }
}

/** Port the demo sign-in provider depends on; Prisma-backed in the app, faked in tests. */
export interface DemoAccounts {
  start(now: Date): Promise<DemoAccount>;
}

export function demoEmail(id: string = randomUUID()): string {
  return `demo-${id}@${DEMO_EMAIL_DOMAIN}`;
}

export function isDemoEmail(email: string): boolean {
  return email.toLowerCase().endsWith(`@${DEMO_EMAIL_DOMAIN}`);
}

/**
 * Deletes every demo account whose time is up. Sessions, answers and feedback go with it
 * through the schema's `ON DELETE CASCADE`. Real users have `demoExpiresAt = NULL` and are
 * never matched. Returns the number of accounts removed.
 */
export async function purgeExpiredDemoUsers(prisma: PrismaClient, now: Date): Promise<number> {
  const { count } = await prisma.user.deleteMany({ where: { demoExpiresAt: { lte: now } } });
  return count;
}

export type DemoAccountOptions = { ttlMs?: number; maxActive?: number };

/**
 * Prisma-backed {@link DemoAccounts}. Starting a demo first purges expired accounts, so the
 * cap frees itself up even where no scheduled cleanup runs (local dev, self-hosting); the
 * Vercel cron job (/api/cron/purge-demo-users) covers quiet periods with no new demos.
 */
export function createPrismaDemoAccounts(
  prisma: PrismaClient,
  { ttlMs = DEMO_TTL_MS, maxActive = DEMO_MAX_ACTIVE_USERS }: DemoAccountOptions = {},
): DemoAccounts {
  return {
    async start(now) {
      await purgeExpiredDemoUsers(prisma, now);
      const active = await prisma.user.count({ where: { demoExpiresAt: { gt: now } } });
      if (active >= maxActive) throw new DemoCapacityError();
      const expiresAt = new Date(now.getTime() + ttlMs);
      const user = await prisma.user.create({
        data: { email: demoEmail(), name: DEMO_USER_NAME, demoExpiresAt: expiresAt },
        select: { id: true, email: true },
      });
      return { ...user, name: DEMO_USER_NAME, expiresAt };
    },
  };
}
