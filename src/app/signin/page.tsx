import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { getCurrentUser, getSignInMethods } from "@/auth";
import { DemoSignInButton, GoogleSignInButton } from "@/components/auth/auth-buttons";
import { MAIN_CONTENT_ID } from "@/components/layout/skip-link";
import { signInErrorMessage } from "@/lib/auth/errors";
import { safeCallbackUrl } from "@/lib/auth/paths";
import { site } from "@/lib/site";

export const metadata: Metadata = { title: "Sign in" };

type SearchParams = Record<string, string | string[] | undefined>;

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  const callbackUrl = safeCallbackUrl(params.callbackUrl);

  // A demo user may come here on purpose, to switch to a real account, so only real users
  // are sent straight on.
  const user = await getCurrentUser();
  if (user && !user.demoExpiresAt) redirect(callbackUrl);
  const inDemo = user !== null;

  const methods = getSignInMethods();
  const error = signInErrorMessage(params.error);

  return (
    <main
      id={MAIN_CONTENT_ID}
      tabIndex={-1}
      className="mx-auto flex max-w-md flex-col gap-8 px-4 py-16 focus:outline-none sm:py-24"
    >
      <header className="flex flex-col gap-2">
        <Link href="/" className="text-accent text-sm font-semibold tracking-wide uppercase">
          {site.name}
        </Link>
        <h1 className="text-3xl font-bold tracking-tight">Sign in</h1>
        <p className="text-muted">
          Sign in to save practice sessions, get feedback and track your progress.
        </p>
      </header>

      {error ? (
        <p
          role="alert"
          className="rounded-md border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm"
        >
          {error}
        </p>
      ) : null}

      {inDemo ? (
        <p className="border-border rounded-md border px-4 py-3 text-sm">
          You&apos;re signed in to a demo account.{" "}
          {methods.google
            ? "Signing in with Google switches to your own account; demo practice isn't carried over. "
            : null}
          <Link href={callbackUrl} className="text-accent underline underline-offset-4">
            Back to the demo
          </Link>
        </p>
      ) : null}

      {methods.google ? <GoogleSignInButton callbackUrl={callbackUrl} /> : null}

      {methods.demo && !inDemo ? (
        <section aria-labelledby="demo-heading" className="flex flex-col gap-3">
          <h2 id="demo-heading" className="font-semibold">
            {methods.google ? "Or try it without an account" : "Try it without an account"}
          </h2>
          <p className="text-muted text-sm">
            The demo gives you a private, throwaway account. Everything you practice is deleted
            after 24 hours.
          </p>
          <DemoSignInButton callbackUrl={callbackUrl} />
        </section>
      ) : null}

      {!methods.google && !methods.demo ? (
        <section aria-labelledby="setup-heading" className="border-border rounded-lg border p-4">
          <h2 id="setup-heading" className="font-semibold">
            Sign-in is not configured
          </h2>
          <p className="text-muted mt-1 text-sm">
            Set <code>GOOGLE_CLIENT_ID</code>, <code>GOOGLE_CLIENT_SECRET</code> and{" "}
            <code>NEXTAUTH_SECRET</code> in <code>.env.local</code>, then restart the dev server.
            The README walks through creating a Google OAuth client. To try the app without Google,
            set <code>DEMO_MODE=true</code> and a <code>NEXTAUTH_SECRET</code> instead.
          </p>
        </section>
      ) : null}
    </main>
  );
}
