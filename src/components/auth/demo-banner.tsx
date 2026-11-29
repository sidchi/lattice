import Link from "next/link";

import { getSignInMethods } from "@/auth";
import { SIGN_IN_PATH } from "@/lib/auth/paths";

/** "in 23 hours" / "in 12 minutes" / "in under a minute", for the demo expiry notice. */
export function formatTimeLeft(expiresAt: Date, now: Date = new Date()): string {
  const minutes = Math.floor((expiresAt.getTime() - now.getTime()) / 60_000);
  if (minutes < 1) return "in under a minute";
  if (minutes < 60) return `in ${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.floor(minutes / 60);
  return `in ${hours} hour${hours === 1 ? "" : "s"}`;
}

/**
 * Shown on signed-in pages for demo accounts, so nobody mistakes a throwaway account for a
 * real one. Renders nothing for real users (and never reads the auth config for them).
 */
export function DemoBanner({ expiresAt, now }: { expiresAt: Date | null; now?: Date }) {
  if (!expiresAt) return null;
  const { google } = getSignInMethods();
  return (
    <aside
      aria-label="Demo account"
      className="rounded-md border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm"
    >
      <strong className="font-semibold">You&apos;re using a demo account.</strong> It and everything
      you practice here are deleted {formatTimeLeft(expiresAt, now)}. Feedback uses the offline
      keyword heuristic.
      {google ? (
        <>
          {" "}
          <Link href={SIGN_IN_PATH} className="underline underline-offset-4">
            Sign in with Google
          </Link>{" "}
          to keep your progress.
        </>
      ) : null}
    </aside>
  );
}
