import type { Metadata } from "next";
import Link from "next/link";

import { MAIN_CONTENT_ID } from "@/components/layout/skip-link";

export const metadata: Metadata = { title: "Account deleted" };

/** Public: shown after deletion, when the visitor no longer has an account (or a session). */
export default function AccountDeletedPage() {
  return (
    <main
      id={MAIN_CONTENT_ID}
      tabIndex={-1}
      className="mx-auto flex max-w-xl flex-col gap-4 px-4 py-24 focus:outline-none sm:px-6"
    >
      <h1 className="text-3xl font-bold tracking-tight">Your account was deleted</h1>
      <p>
        Your profile, practice sessions, answers, feedback and review cards have been permanently
        removed. You have been signed out.
      </p>
      <p>
        <Link href="/" className="text-accent underline-offset-4 hover:underline">
          Back to the home page
        </Link>
      </p>
    </main>
  );
}
