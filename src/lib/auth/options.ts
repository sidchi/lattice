import type { Account, NextAuthOptions, Profile } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import GoogleProvider, { type GoogleProfile } from "next-auth/providers/google";

import { DemoCapacityError, type DemoAccounts } from "@/lib/demo/accounts";
import type { AuthConfig } from "@/lib/env";

import { isDemoTokenExpired } from "./demo-token";
import { SIGN_IN_PATH } from "./paths";
import type { OAuthIdentity, UserStore } from "./users";

const DAY_SECONDS = 24 * 60 * 60;

/** Session lifetime. Rolling: any request after {@link SESSION_UPDATE_AGE} extends it. */
export const SESSION_MAX_AGE = 30 * DAY_SECONDS;
export const SESSION_UPDATE_AGE = DAY_SECONDS;

/** NextAuth provider id of the no-sign-in demo (a credentials provider with no fields). */
export const DEMO_PROVIDER_ID = "demo";

/**
 * Turns a provider profile into an identity we are willing to trust, or `null`.
 *
 * Accounts are keyed on email, so an unverified email would let someone claim another
 * person's history. Google reports `email_verified`; anything else is refused until it has
 * an equivalent check.
 */
export function identityFromProfile(
  account: Pick<Account, "provider"> | null | undefined,
  profile: Profile | undefined,
): OAuthIdentity | null {
  if (account?.provider !== "google" || !profile) return null;
  const google = profile as Partial<GoogleProfile>;
  if (google.email_verified !== true || !google.email) return null;
  return { email: google.email, name: google.name ?? null, image: google.picture ?? null };
}

type Callbacks = Required<
  Pick<NonNullable<NextAuthOptions["callbacks"]>, "signIn" | "jwt" | "session">
>;

/**
 * NextAuth callbacks, split out of {@link buildAuthOptions} so tests can drive them with a
 * mocked provider profile and no OAuth round trip.
 *
 * - `signIn` rejects identities we cannot trust (see {@link identityFromProfile}). A demo
 *   sign-in is trusted because our own `authorize` created the account a moment earlier.
 * - `jwt` runs with the provider profile only on sign-in: it upserts our `User` row and
 *   stores *our* id in `token.sub`, replacing Google's subject id. Later requests just
 *   decrypt the cookie, with no database read. Demo tokens also carry the account's expiry.
 * - `session` exposes that id as `session.user.id` to server code and the client, and drops
 *   the user from an expired demo session so it reads as signed out.
 */
export function createAuthCallbacks(
  users: UserStore,
  { now = Date.now }: { now?: () => number } = {},
): Callbacks {
  return {
    signIn({ user, account, profile }) {
      if (account?.provider === DEMO_PROVIDER_ID) return Boolean(user.id && user.demoExpiresAt);
      return identityFromProfile(account, profile) !== null;
    },

    async jwt({ token, user, account, profile }) {
      if (!account) return token;
      if (account.provider === DEMO_PROVIDER_ID) {
        if (!user.demoExpiresAt) throw new Error("demo sign-in without an expiry");
        return {
          ...token,
          sub: user.id,
          email: user.email,
          name: user.name,
          picture: null,
          demoExpiresAt: user.demoExpiresAt,
        };
      }
      const identity = identityFromProfile(account, profile);
      if (!identity) throw new Error("jwt callback reached with an untrusted identity");
      const saved = await users.upsertFromIdentity(identity);
      return {
        ...token,
        sub: saved.id,
        email: saved.email,
        name: saved.name,
        picture: saved.image,
      };
    },

    session({ session, token }) {
      // Returning the default session (no `user.id`) is how NextAuth v4 says "nobody":
      // getCurrentUser() and useSession() both treat it as signed out.
      if (!token.sub || !token.email || isDemoTokenExpired(token, now())) return session;
      return {
        ...session,
        user: {
          id: token.sub,
          email: token.email,
          name: token.name ?? null,
          image: token.picture ?? null,
          demoExpiresAt: token.demoExpiresAt ?? null,
        },
      };
    },
  };
}

/**
 * The demo "provider": a credentials provider with no fields. `authorize` creates a fresh
 * demo account and NextAuth issues the same encrypted session cookie a Google sign-in gets,
 * so middleware, `requireUser()` and ownership checks need no demo special case. Returning
 * `null` (capacity reached) sends the visitor back to /signin?error=CredentialsSignin.
 */
export function demoProvider(demo: DemoAccounts, now: () => number = Date.now) {
  return CredentialsProvider({
    id: DEMO_PROVIDER_ID,
    name: "Demo",
    credentials: {},
    async authorize() {
      try {
        const account = await demo.start(new Date(now()));
        return {
          id: account.id,
          email: account.email,
          name: account.name,
          demoExpiresAt: account.expiresAt.getTime(),
        };
      } catch (error) {
        if (error instanceof DemoCapacityError) return null;
        throw error;
      }
    },
  });
}

export type AuthDependencies = {
  users: UserStore;
  demo: DemoAccounts;
  now?: () => number;
};

/**
 * Full NextAuth configuration. Pure: everything environment- or database-specific is passed
 * in, so tests build it without touching `process.env` or Prisma.
 */
export function buildAuthOptions(
  config: AuthConfig,
  { users, demo, now = Date.now }: AuthDependencies,
): NextAuthOptions {
  const providers: NextAuthOptions["providers"] = [];
  if (config.google) {
    providers.push(
      GoogleProvider({
        clientId: config.google.clientId,
        clientSecret: config.google.clientSecret,
        // Always show the account chooser, so signing out and back in can switch accounts.
        authorization: { params: { prompt: "select_account" } },
      }),
    );
  }
  if (config.demo) providers.push(demoProvider(demo, now));

  return {
    secret: config.secret,
    // JWT sessions keep middleware database-free (it runs on the Edge runtime) and need no
    // session table. The trade-off is revocation: see the README's auth section.
    session: { strategy: "jwt", maxAge: SESSION_MAX_AGE, updateAge: SESSION_UPDATE_AGE },
    providers,
    pages: { signIn: SIGN_IN_PATH, error: SIGN_IN_PATH },
    callbacks: createAuthCallbacks(users, { now }),
  };
}
