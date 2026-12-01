# Demo mode

[← Lattice docs](README.md)

With `DEMO_MODE=true`, `/signin` offers "Try the demo". One click creates a private,
throwaway account and signs the visitor in. No Google account is needed, and it works on
preview deployments, which Google OAuth can't (redirect URIs can't be wildcards).

```
 "Try the demo" ──POST──▶ NextAuth credentials provider "demo" (no fields, CSRF-checked)
                             authorize(): purge expired demos ▶ count live ones (cap 1,000)
                                          ▶ create User { email: demo-<uuid>@demo.lattice.invalid,
                                                          demoExpiresAt: now + 24 h }
                             jwt: { sub, demoExpiresAt }   ──▶ same encrypted session cookie
 every request:  middleware + session callback treat now ≥ demoExpiresAt as signed out
 daily:          Vercel Cron ──Bearer CRON_SECRET──▶ /api/cron/purge-demo-users
                                                     DELETE expired demo users (cascades)
```

- **A real account, not a shared one.** Each visitor gets their own `User` row, so ownership
  checks, history and feedback work unchanged and one visitor can never see or edit another's
  answers. A single shared demo login would leak answers between strangers and invite
  vandalism.
- **No auth bypass.** Demo sign-in goes through NextAuth's normal endpoint and issues the same
  encrypted cookie as Google, so middleware, `requireUser()` and every check run as usual.
  The email uses the reserved `.invalid` TLD, so it can never collide with a verified Google
  address.
- **Expiry in two places, cleanup in two places.** The token carries `demoExpiresAt`. Edge
  middleware and the session callback share one rule (`src/lib/auth/demo-token.ts`), so an
  expired demo reads as signed out everywhere, with a "your demo has ended" message, even
  before its row is purged. Rows are deleted by the daily cron, and also whenever someone
  starts a new demo, so self-hosted deployments without a scheduler stay bounded too.
- **Cost and abuse limits.** Demo accounts always get the offline heuristic evaluator, so the
  demo is never a free, unauthenticated endpoint for a paid LLM. A soft cap of 1,000 live
  demo accounts bounds database growth between purges; at the cap the visitor sees "the demo
  is at capacity".
- **Clearly labeled.** Signed-in pages show a banner with the time left. A demo user can open
  `/signin` to switch to Google (demo data isn't carried over).

Trade-offs worth discussing:

- **The cap is soft and global.** Check-then-insert isn't atomic, so a burst can overshoot by
  its size, and one client can use up the cap for everyone. Per-IP rate limiting (Vercel
  Firewall rules or a Redis token bucket) is the next layer; it needs shared state that this
  app doesn't have yet.
- **No "keep my demo progress".** Moving a demo user's sessions to a Google account on sign-in
  is a small transaction (re-parent the sessions, delete the demo user), but it adds an
  account-merging path to auth, so it waits until someone asks for it.
- **Purge is one `DELETE … WHERE demoExpiresAt <= now()`** over an index, cascading through
  sessions, answers and feedback. At hundreds of rows a day that is instant. At much larger
  volume it would be batched to keep transactions short.
