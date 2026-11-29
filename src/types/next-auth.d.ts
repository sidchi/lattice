import type { DefaultSession } from "next-auth";

declare module "next-auth" {
  interface Session {
    user: {
      /** Our `User.id`, set by the jwt callback at sign-in (not the Google subject id). */
      id: string;
      email: string;
      /** Demo accounts only: when the account expires, in epoch milliseconds. */
      demoExpiresAt?: number | null;
    } & Omit<NonNullable<DefaultSession["user"]>, "email">;
  }

  /** What a provider's `authorize` returns; the demo provider adds its expiry. */
  interface User {
    demoExpiresAt?: number;
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    /** Demo accounts only: epoch milliseconds after which the session is treated as ended. */
    demoExpiresAt?: number;
  }
}
