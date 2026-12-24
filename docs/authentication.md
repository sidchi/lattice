# Authentication

[← Lattice docs](README.md)

```
 /dashboard ──▶ middleware: valid session cookie? ──no──▶ /signin?callbackUrl=/dashboard
                    │ yes                                   │ "Continue with Google"
                    ▼                                       ▼
            page: requireUser() ◀── session cookie ── /api/auth/callback/google
                                    (our User.id)        signIn: verified email only
                                                         jwt: upsert User by email
```

- **Google OAuth via NextAuth v4** (`src/lib/auth/options.ts`). Only verified Google emails are
  accepted, because users are keyed on email. On first sign-in the `jwt` callback upserts the
  `User` row and puts _our_ id, not Google's subject id, into the token. `session.user.id` is
  that id everywhere.
- **JWT sessions, no session table.** The cookie is an encrypted JWT (30-day rolling expiry), so
  checking a session is a decrypt, not a query, and middleware stays Edge-compatible. The cost is
  revocation: signing out clears one browser, and a stolen cookie stays valid until it expires.
  If that matters later, switch to database sessions or add a per-user `tokenVersion` checked in
  the `jwt` callback. One revocation _is_ handled: `getCurrentUser()` checks that the user row
  still exists, so a cookie for a deleted account (see [Account data rights](account-data.md))
  or a purged demo account reads as signed out.
- **Two layers of protection.** `src/middleware.ts` redirects anonymous requests to `/signin`
  early (cheap, cookie-only). Pages call `requireUser()` from `src/auth.ts`, which is the actual
  authorization check, so a middleware bypass or a missing matcher entry can't expose data.
- **No open redirects.** `callbackUrl` is reduced to a same-origin path
  (`src/lib/auth/paths.ts`); absolute, protocol-relative and backslash URLs fall back to
  `/dashboard`. Error codes on `/signin` map to fixed copy and are never echoed.
- **Testable seams.** The callbacks depend on a `UserStore` interface. Unit tests drive them with
  a mocked Google profile and an in-memory store. The Prisma store is tested against a real
  SQLite database, and the middleware against real encrypted cookies.
- **Admin role.** `/admin` is a protected prefix (sign-in redirect in middleware), and the role
  itself is checked against the database on every admin request, never read from the cookie, so
  revoking it applies immediately. See [Question authoring](question-authoring.md#admin-role).
