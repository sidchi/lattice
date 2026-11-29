/**
 * Demo-session expiry rule, shared by the NextAuth session callback (Node) and the
 * middleware (Edge), so both draw the line at the same instant. No imports, so it is safe in
 * either runtime.
 */

/** `?error=` code the sign-in page shows when a demo session has run out. */
export const DEMO_EXPIRED_ERROR = "DemoExpired";

/**
 * True once a demo session's account has expired (and may already have been purged). Real
 * users' tokens have no `demoExpiresAt` and never expire this way.
 */
export function isDemoTokenExpired(
  token: { demoExpiresAt?: number | null },
  now: number = Date.now(),
): boolean {
  return typeof token.demoExpiresAt === "number" && now >= token.demoExpiresAt;
}
