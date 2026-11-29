import { timingSafeEqual } from "node:crypto";

/**
 * Checks the `Authorization: Bearer <CRON_SECRET>` header Vercel Cron sends with every
 * scheduled request. Without a configured secret nothing is authorized, so a forgotten
 * variable fails closed instead of opening the endpoint to the internet. Compared in
 * constant time so the secret can't be recovered byte by byte from response timings.
 */
export function isAuthorizedCronRequest(
  authorization: string | null,
  secret: string | undefined,
): boolean {
  if (!secret || !authorization) return false;
  const expected = Buffer.from(`Bearer ${secret}`);
  const actual = Buffer.from(authorization);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
