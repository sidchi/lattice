# Production: Postgres on Vercel

[← Lattice docs](README.md)

Development and the default test run use SQLite, so a fresh clone needs no database server.
Production runs on Postgres. Both run the same Prisma models.

```
 prisma/schema.prisma ── npm run db:sync-postgres ──▶ prisma/postgres/schema.prisma   (generated)
 (canonical, SQLite)                                   identical models, postgresql provider
        │                                                        │
 prisma/migrations/ (SQLite)                        prisma/postgres/migrations/ (Postgres)
        │                                                        │
        └──────────── prisma.config.ts picks one by the DATABASE_URL scheme ─────────┘
                       file:… → SQLite        postgres://… → Postgres
                                       │
              src/lib/db.ts: better-sqlite3 adapter │ pg adapter (pool of 5 per instance)
```

- **The URL picks the provider.** `prisma.config.ts` reads `DATABASE_URL` (or `DIRECT_URL`) and
  points every Prisma CLI command at the matching schema and migrations. So `prisma generate`
  builds a client for the database this environment actually uses, and `migrate deploy`
  applies that provider's migrations. `src/lib/db.ts` picks the driver adapter the same way. A
  client generated for the other provider fails at startup with the command that fixes it.
- **One source of truth, checked.** The Postgres schema is generated from the SQLite one (only
  the datasource differs). A unit test and a CI step fail if it is stale. Each migration
  directory is then checked against its own schema with `prisma migrate diff --exit-code`, so
  the two SQL histories can't drift apart from the models or from each other.
- **The whole suite runs on both.** The CI `postgres` job runs every unit test against a real
  Postgres 16, with each test database in its own schema (`TEST_DATABASE_URL`, see
  `src/test/db.ts`). That found a real bug SQLite hides: two concurrent first sign-ins raced
  Prisma's read-then-write `upsert`, and one failed on the unique email. SQLite serializes
  writers, so it can't happen there. The user store now retries once on a unique violation.
- **Pooling for serverless.** Every warm function instance holds its own pool, so the pool is
  small (5). Point `DATABASE_URL` at a pooler (Neon's or Supabase's pooled endpoint,
  PgBouncer) and `DIRECT_URL` at the direct endpoint. The CLI prefers `DIRECT_URL` because
  migrations take advisory locks, which transaction-mode poolers don't support.
- **Guard rails.** Env validation rejects unknown URL schemes (without echoing the URL, which
  usually holds a password), `DIRECT_URL` without Postgres, and SQLite on Vercel, where the
  filesystem is read-only and per instance.

## Deploying to Vercel

1. Create a Postgres database (Neon via the Vercel Marketplace works; any Postgres 14+ does).
2. Import the repo in Vercel and set the environment variables: `DATABASE_URL` (pooled),
   `DIRECT_URL` (direct), `NEXTAUTH_SECRET`, `CRON_SECRET`, and `DEMO_MODE=true` and/or the
   Google pair. In Google Cloud Console, add
   `https://<your-domain>/api/auth/callback/google` as a redirect URI.
3. Deploy. `vercel.json` runs `npm run vercel-build`: `prisma generate`, `prisma migrate
deploy`, `prisma db seed` (idempotent upserts), then `next build`. It also schedules the
   daily crons: demo cleanup and the feedback job sweep. On a paid plan, run
   `/api/cron/feedback-jobs` every minute instead, so retries nobody is watching don't wait a
   day (see [Answer feedback](feedback.md)).

Other production settings: baseline security headers on every response (`next.config.ts`:
no framing, `nosniff`, a strict referrer policy, camera/mic/location off). NextAuth trusts
Vercel's forwarded host, so `NEXTAUTH_URL` can be left unset on Vercel.

Trade-offs worth discussing:

- **Two migration histories.** A schema change needs a migration in each directory. Generate
  the Postgres one with `prisma migrate diff --from-config-datasource --to-schema
prisma/postgres/schema.prisma --script` against a Postgres database; CI catches a missing
  or wrong one. The alternative, Postgres everywhere (Docker in dev and tests), removes the
  duplication but costs every contributor a database server and makes the suite slower.
  Keeping SQLite for the inner loop and running the full suite on Postgres in CI gets most of
  both.
- **Migrating during the build.** Simple, and a failed migration fails the deploy before any
  traffic moves. The catch: Vercel also builds previews. A preview that shares the production
  `DATABASE_URL` would apply a PR's migration to production before it merges, so preview
  deployments need their own database (Neon branches per preview do this). Migrations also
  need to stay backward compatible (expand, then contract), because the old deployment keeps
  serving while the new one builds.
- **Collation.** Lists sort by title then slug. SQLite compares bytes; Postgres uses the
  database's collation. The suite passes on both C and ICU `en-US` collations, but sorting
  of titles that differ only in case or punctuation can differ between environments.
- **No CSP yet.** Next.js inlines bootstrap scripts, so a meaningful Content-Security-Policy
  needs per-request nonces from middleware. That is a separate change.
