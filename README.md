# Lattice

[![CI](https://github.com/sidchi/lattice/actions/workflows/ci.yml/badge.svg)](https://github.com/sidchi/lattice/actions/workflows/ci.yml)

Interview practice platform: a curated question bank, timed mock interviews, and rubric-based AI
feedback that tracks your weak areas over time.

> Status: feature-complete for v1 (question bank, Google sign-in and a no-account demo, timed practice sessions, rubric feedback, history, E2E and accessibility tests, Postgres and Vercel deployment). See [ROADMAP.md](ROADMAP.md) for what is built and what is next.

## Why

Most interview prep tools are flashcards. Real interviews are timed, open-ended and judged against
an (unwritten) rubric. Lattice makes that rubric explicit: you answer under time pressure, get
scored on the same dimensions an interviewer uses, and see which dimensions keep costing you.

## Architecture

```
            ┌──────────────────────────── Next.js 15 (App Router) ────────────────────────────┐
 Browser ──▶│  Server Components (pages)   Route Handlers (/api/*)   Server Actions           │
            │            │                         │                        │                 │
            │            └──────────────┬──────────┴────────────────────────┘                 │
            │                    src/lib (domain logic, env validation)                       │
            └───────────────┬──────────────────────┬──────────────────────┬──────────────────┘
                            ▼                      ▼                      ▼
                    Prisma (SQLite dev,     NextAuth (Google     AnswerEvaluator: LLM over
                    Postgres prod)          OAuth)               fetch, or offline heuristic
```

SQLite keeps a fresh clone at zero setup; production runs the same schema on Postgres (see
[Production](#production-postgres-on-vercel)).

| Concern       | Choice                                                       |
| ------------- | ------------------------------------------------------------ |
| Framework     | Next.js 15 App Router, React 19, TypeScript (strict)         |
| Styling       | Tailwind CSS v4 with CSS-variable design tokens              |
| Config        | `zod`-validated environment (`src/lib/env.ts`)               |
| Data          | Prisma 7 (driver adapters), SQLite in dev, Postgres in prod  |
| Auth          | NextAuth v4, Google OAuth, encrypted JWT session cookies     |
| Testing       | Vitest + Testing Library (jsdom), Playwright + axe-core E2E  |
| Quality gates | ESLint (`next/core-web-vitals`, `next/typescript`), Prettier |
| CI            | GitHub Actions: lint → types → test → build; Postgres; E2E   |
| Hosting       | Vercel (`vercel.json`), daily Vercel Cron for demo cleanup   |

## Getting started

Requires Node.js 20.18+ (CI uses the version in `.nvmrc`).

```bash
npm ci
cp .env.example .env.local   # optional; DATABASE_URL defaults to file:./dev.db
npm run db:deploy            # create the SQLite database from prisma/migrations
npm run db:seed              # load the question bank (safe to re-run)
npm run dev                  # http://localhost:3000
```

Health check: `curl localhost:3000/api/health`.

To click around without setting up Google, put `DEMO_MODE=true` and a `NEXTAUTH_SECRET` in
`.env.local`: `/signin` then offers "Try the demo" (see [Demo mode](#demo-mode)).

### Enabling Google sign-in

Sign-in is off until it is configured; `/signin` then shows setup instructions instead of the
Google button.

1. In Google Cloud Console, create an **OAuth client ID** of type _Web application_.
2. Add the authorized redirect URI `http://localhost:3000/api/auth/callback/google`.
3. Put `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and a `NEXTAUTH_SECRET`
   (`openssl rand -base64 32`) in `.env.local` and restart `npm run dev`.

Env validation refuses a half-configured setup (only one Google credential, or Google without a
secret) at startup rather than at the first sign-in.

## Scripts

| Script                     | What it does                                          |
| -------------------------- | ----------------------------------------------------- |
| `npm run dev`              | Dev server                                            |
| `npm run build`            | Production build                                      |
| `npm run lint`             | ESLint                                                |
| `npm run format[:check]`   | Prettier (write / verify)                             |
| `npm run typecheck`        | `tsc --noEmit`                                        |
| `npm test`                 | Unit tests (`npm run test:coverage` for v8 coverage)  |
| `npm run check`            | Everything CI runs except the build and E2E           |
| `npm run e2e`              | Playwright end-to-end + accessibility suite           |
| `npm run e2e:prepare`      | Rebuild the E2E database (the suite runs it itself)   |
| `npm run e2e:report`       | Open the last E2E HTML report                         |
| `npm run db:migrate`       | Create a migration after editing the Prisma schema    |
| `npm run db:deploy`        | Apply committed migrations                            |
| `npm run db:seed`          | Upsert the question bank                              |
| `npm run db:reset`         | Drop, re-migrate and re-seed the dev database         |
| `npm run db:studio`        | Browse data in Prisma Studio                          |
| `npm run db:sync-postgres` | Regenerate `prisma/postgres/schema.prisma`            |
| `npm run vercel-build`     | Vercel's build: generate, migrate, seed, `next build` |

## Data model

```
User 1──n PracticeSession 1──n Answer 1──1 Feedback 1──n FeedbackScore
                                 n
                                 │
                                 1
                  Company 1──n QuestionCompany n──1 Question
```

| Model             | Notes                                                                                      |
| ----------------- | ------------------------------------------------------------------------------------------ |
| `Question`        | Natural key `slug`; `category` (system design, behavioral, coding), `difficulty`, time box |
| `Company`         | Filter tags. Illustrative topic fits, not claims that a company asked a question           |
| `PracticeSession` | One timed mock interview. Not called `Session`: Auth.js needs that name for login sessions |
| `Answer`          | One per question per session, ordered by `position`; `RESTRICT` keeps answered questions   |
| `Feedback`        | Rubric evaluation of an answer, with one `FeedbackScore` row per rubric dimension          |

Rubric scores are rows rather than a JSON column so "weakest dimensions over time" is a
`GROUP BY`, and the schema stays portable between SQLite and Postgres. Deleting a user
cascades to their sessions, answers and feedback.

The seed (`src/lib/seed`) validates the whole question bank before writing (duplicate slugs,
unknown company tags), then upserts on slugs inside one transaction, so it is safe to re-run
after editing questions. CI applies the migrations to a fresh database, fails if
`prisma migrate diff` finds any drift from `schema.prisma`, and runs the seed.

## Question bank

`/questions` lists the bank with category, difficulty and company filters; `/questions/<slug>`
shows the full prompt. Both are public: browsing should not need an account, while practice
sessions (`/practice`, `/history`) do.

```
/questions?category=coding&difficulty=hard&company=stripe&page=2
           └──────────── parseQuestionFilters() ─────────────┘
                                │  forgiving: bad values drop that one filter
                                ▼
            listQuestions()  +  getQuestionFacets()      (src/lib/questions/repository.ts)
                                │
                                ▼
            questionsHref(filters) === requested URL ? render : redirect(canonical)
```

- **URL is the state.** Filters are query parameters with public slugs (`system-design`, not
  `SYSTEM_DESIGN`), so every view is linkable and the back button works. The filter form is a
  plain GET form: no client JavaScript, no client state to keep in sync.
- **One URL per view.** A GET form submits empty selects (`?category=&company=`), and links pick up
  stray parameters. The page redirects any non-canonical query, including a page past the end,
  to the canonical URL built by `questionsHref()`, which also makes caching and analytics simpler.
- **Faceted counts.** Each filter option shows how many questions it would return. Each facet
  applies every _other_ active filter but not its own (the usual faceted-search rule), so with
  `category=coding` selected the category list still shows the system-design count. Zero-count
  options are disabled rather than hidden, so the list does not jump around.
- **Deterministic paging.** Ordered by title, then slug. Ordering by difficulty would sort
  alphabetically (`EASY, HARD, MEDIUM`) because enums are `TEXT` on SQLite. Paging is
  `OFFSET`-based, which is fine for a bank of hundreds; a large, frequently changing list would
  want keyset pagination.
- **Tested end to end.** The read model and both pages are tested against a real SQLite database
  loaded with the real seed, not mocked query results.

## Practice sessions

`/practice` starts a timed mock interview: one question from its detail page ("Practice this
question"), or 1-3 random questions filtered by category and difficulty. `/practice/<id>` runs
the session and, once it is submitted, shows a read-only review.

```
 start ──▶ PracticeSession IN_PROGRESS ──submit / deadline + 30 s grace──▶ SUBMITTED
            answers pre-created empty          (one-way, guarded by a conditional UPDATE)
               ▲
               │ autosave every 15 s while dirty, on question switch, and on "Save now"
          PracticeRunner (client) ── countdown from the server deadline, clock skew removed
```

- **The server owns the clock.** The deadline is `startedAt + timeLimitSec`, both stored when the
  session starts (the time box is copied from the questions, so later edits can't move it). The
  browser renders a countdown corrected for its own clock offset, and auto-submits at zero. The
  server accepts writes until the deadline plus a 30-second grace period, which absorbs network
  latency, not extra thinking time.
- **No background job for expiry.** A session whose grace period has passed is finalized lazily
  on its next read or write, with `submittedAt` set to the deadline and the last autosave as the
  answer. A closed laptop still ends up with a correctly submitted session.
- **Race-safe, idempotent writes.** Saves and submit run in a transaction that rechecks the status,
  and the status flip is a conditional `UPDATE … WHERE status = 'IN_PROGRESS'`, so a late autosave
  cannot modify a submitted session. Submitting twice is a no-op success (double clicks, retries).
  Time spent per answer only grows and is capped at the time box, so a stale second tab cannot
  roll it back.
- **Server actions are endpoints.** Every action re-authenticates with `requireUser()` and
  validates its arguments with zod. Ownership is part of every query, and another user's session
  id behaves exactly like a missing one (`not_found`, 404), so ids cannot be probed.
- **Time is measured, not counted.** The runner credits wall-clock time to the question on
  screen whenever it saves or switches, because background tabs throttle `setInterval` to a
  minute or more.

Trade-off: two tabs editing the same answer are last-write-wins. An answer `version` column with
compare-and-set would detect it; for a single-user practice tool the simpler model wins.

## Answer feedback

Once a session is submitted, "Get feedback" scores every answer against the rubric for its
category and stores the result. Each answer gets a 1-5 score per dimension with a comment, a
short summary, and an overall score.

```
 review page ──"Get feedback"──▶ requestFeedbackAction ──▶ generateSessionFeedback
                                  (requireUser, zod)          │ submitted sessions only, owner-scoped
                                                              │ skip answers that already have feedback
                                                              ▼ (empty answers: fixed score, no call)
                         AnswerEvaluator.evaluate(question, answer, rubric)   ×N in parallel
                         ├─ LlmEvaluator ── prompt.ts ──▶ ChatModel ──▶ Anthropic Messages API
                         │      ▲ output.ts: extract JSON,      └─────▶ OpenAI-compatible Chat API
                         │      │ validate vs. rubric, 1 repair try      (OpenAI, Ollama, vLLM, …)
                         └─ HeuristicEvaluator (offline default, deterministic)
                                                              │
                         overall = rubric-weighted mean ──▶ Feedback + FeedbackScore rows
```

| Category      | Dimensions (weight)                                                                                          |
| ------------- | ------------------------------------------------------------------------------------------------------------ |
| System design | Requirements (1), Architecture (1.5), Scalability & reliability (1.5), Trade-offs (1.5), Communication (1)   |
| Behavioral    | Situation & stakes (1), Actions (1.5), Impact (1.5), Reflection (1), Communication (1)                       |
| Coding        | Approach (1), Correctness (2), Complexity (1), Edge cases & testing (1), Code quality (1), Communication (1) |

- **The rubric is data.** `src/lib/feedback/rubric.ts` drives the prompt, the validation of the
  evaluator's output, the overall score and the UI. Each stored feedback row records the rubric
  version it was scored against.
- **Provider-agnostic.** Everything depends on `AnswerEvaluator`. The LLM evaluator talks to a
  two-method `ChatModel`, and each provider adapter is a small function over `fetch`, so there are
  no vendor SDKs. Configure with `LLM_PROVIDER` (`anthropic` or `openai`), `LLM_API_KEY`,
  `LLM_MODEL` and optionally `LLM_BASE_URL`, which points `openai` at any compatible server such as
  a local Ollama. With nothing set, the offline heuristic runs, so a fresh clone works end to end.
  The UI labels heuristic scores as keyword coverage, not a real review.
- **Model output is untrusted input.** Replies are parsed out of fences or prose, then
  schema-checked: every dimension exactly once, nothing extra, integer scores within 1-5. On a
  violation the model gets one repair turn that shows its own reply and the exact problem. The
  overall score is computed by Lattice, never by the model, so it is reproducible from the stored
  dimension scores.
- **Prompt injection is contained, not ignored.** The answer is fenced in tags (tag-like text inside
  it is neutralized) and the system prompt says to treat it as data. The worst a successful injection
  can do is inflate the scores on the attacker's own answer, which only that user sees.
- **Resilient transport.** Per-request timeout, bounded retries with jittered exponential backoff
  for 429/5xx and network errors (honoring `Retry-After`), no retries on 4xx or after the caller
  cancels, and an overall per-answer budget.
- **Idempotent, partial, race-safe.** Answers that already have feedback are skipped unless the user
  regenerates. One failed answer doesn't discard the others, and a retry only re-evaluates the
  failures. A failed regenerate keeps the previous feedback. If two requests race, the unique
  `Feedback.answerId` decides: one insert wins and the other reports `skipped`.

Trade-offs worth discussing:

- **Synchronous evaluation.** The request waits for the model (seconds per answer, in parallel,
  at most three answers). That keeps the architecture to one process and no queue. At real scale
  this becomes a job queue with status polling or streaming, and the idempotent, per-answer
  service is already the shape a worker needs.
- **Racing duplicate requests can both pay for a model call** even though only one result is
  stored. A short-lived "evaluating" lease per answer would prevent that; for one user clicking a
  button, the unique constraint is enough.
- **Regenerate is not rate-limited** for signed-in users yet. Demo accounts, which anyone can
  create, never reach the paid model (see [Demo mode](#demo-mode)); real users still want a
  per-user budget before a large public launch.
- **Scores from different evaluators aren't comparable.** The evaluator id and rubric version are
  stored with every row, and `/history` can narrow progress to one evaluator.

## History and progress

`/history` shows what you have practiced and where to focus next: headline numbers, average
score per session over time, the rubric dimensions that most need work, a per-category
breakdown, and every submitted session (paged, newest first). The dashboard shows a snapshot.

```
 /history ──▶ requireUser ──▶ getProgressSummary ─┬─ finalizeExpiredSessions (lazy expiry, all at once)
                                                  ├─ count / SUM(timeSpentSec) over SUBMITTED sessions
                                                  ├─ Feedback rows ──▶ progress.ts: per-session means,
                                                  │                    recent trend, per-category means
                                                  └─ FeedbackScore GROUP BY dimension ──▶ weak areas
              ──▶ listSessionHistory (OFFSET paging)
              ──▶ ScoreTrendChart: server-rendered SVG + table fallback, no chart library
```

- **Weak areas are a GROUP BY.** Dimension scores are rows (not JSON), so "weakest dimensions"
  is `AVG(score) … GROUP BY dimension` in the database. Shared dimensions such as
  Communication pool across categories. An area needs at least 2 scores and an average below 4
  to be called weak, so one bad answer is not a pattern and a strong candidate isn't told to fix
  their best dimension. Each area links to practice questions in its category.
- **Like with like.** The offline heuristic and an LLM grade on different curves. When a user's
  scores come from more than one evaluator, a "Scored by" filter (`?scoredBy=`) narrows every
  number to one. Empty-answer scores count under every evaluator, since not answering is a 1
  whoever grades. The filter value must be an evaluator the user actually has scores from.
- **Honest chart.** The y axis is always the full 1-5 scale, so a move from 3.0 to 3.2 doesn't
  look like a cliff. The x axis is session order rather than calendar time: progress is per
  attempt, and even spacing keeps every point hoverable. Each point has a tooltip, and the same
  numbers are available as a table. The trend line compares your last sessions (up to 5) with
  the same number before them, shrinking the window for newer users.
- **History doesn't depend on opening a session.** Expiry is lazy (see Practice sessions), so a
  session abandoned in a closed tab is still `IN_PROGRESS` in the database. History applies the
  same rule to all of a user's sessions before reading, so it counts as submitted at its
  deadline.
- **Pure core, real database in tests.** The maths (`src/lib/history/progress.ts`) and chart
  geometry (`chart.ts`) are pure functions with unit tests; the service and page are tested
  against a throwaway SQLite database with the real seed.

Trade-offs worth discussing:

- **Read-time aggregation.** Every visit recomputes from `Feedback` rows. That is a handful of
  indexed queries for a person's practice history (hundreds of rows), and it can never drift
  from the source data. At much larger scale, a per-user rollup table updated when feedback is
  written would make reads O(1), at the cost of keeping two copies consistent.
- **Unweighted means.** A session's score is the mean of its answers' overall scores, and a
  weak area is the plain mean of its dimension scores. Recency weighting (e.g. an exponential
  moving average) would react faster to improvement; the plain mean is easier to explain and
  verify by hand, and the separate recent-trend comparison covers "am I improving?".
- **Rubric versions are not filtered.** Every rubric is still version 1. When one changes, the
  stored `rubricVersion` lets progress split or filter by version the same way it does by
  evaluator.

## Authentication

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
  the `jwt` callback.
- **Two layers of protection.** `src/middleware.ts` redirects anonymous requests to `/signin`
  early (cheap, cookie-only). Pages call `requireUser()` from `src/auth.ts`, which is the actual
  authorization check, so a middleware bypass or a missing matcher entry can't expose data.
- **No open redirects.** `callbackUrl` is reduced to a same-origin path
  (`src/lib/auth/paths.ts`); absolute, protocol-relative and backslash URLs fall back to
  `/dashboard`. Error codes on `/signin` map to fixed copy and are never echoed.
- **Testable seams.** The callbacks depend on a `UserStore` interface. Unit tests drive them with
  a mocked Google profile and an in-memory store. The Prisma store is tested against a real
  SQLite database, and the middleware against real encrypted cookies.

## End-to-end tests and accessibility

`npm run e2e` drives the production build in Chromium: sign-in, the full practice flow and the
results it produces, plus an automated accessibility audit of every page.

```bash
npx playwright install chromium   # once
npm run build                     # E2E runs against `next start`, not the dev server
npm run e2e                       # fresh e2e/.state/e2e.db, app on :3100, then the suite
```

```
 playwright.config.ts ── webServer: e2e/prepare.ts ──▶ fresh SQLite: migrations + real seed + personas
        │                           └──▶ next start :3100 (sign-in on, offline feedback evaluator)
        ▼
 auth.spec.ts           redirects with return paths · OAuth start (stopped at Google's door)
                        · forged cookie rejected · open-redirect guard · sign out
 practice.spec.ts       question → answer → save → reload → submit → feedback → history/dashboard
                        · another user gets 404 · multi-question autosave · empty states
 accessibility.spec.ts  axe (WCAG 2.1 A/AA + 2.2 AA) on every page, light and dark
                        · skip link · visible focus · keyboard-only practice session
```

- **Real app, real database, no mocks inside the server.** The suite runs the production build
  against a fresh SQLite database with the committed migrations and the real question bank.
  Feedback uses the offline heuristic evaluator, so results are deterministic and need no keys.
- **Signing in without Google.** A test can't complete a real Google login, so the flow is split
  at the one step that needs Google. `auth.spec.ts` clicks "Continue with Google" and checks the
  authorization request NextAuth builds (client id, redirect URI, `prompt=select_account`,
  state/PKCE, the preserved return path), intercepting it before it leaves the browser. Signed-in
  tests start from the cookie a completed sign-in would set: users are provisioned through the
  same `UserStore` the OAuth callback uses, and the cookie is encrypted with NextAuth's own
  `encode()`, so middleware, `getServerSession`, `requireUser` and ownership checks all run for
  real. The app has no test-only login route or auth bypass.
- **Isolation by persona.** Each spec signs in as its own user (`e2e/support/personas.ts`), so
  specs run in parallel on one database. Assertions about counts are relative to the state at
  the start of the test, so CI retries stay meaningful.
- **Offline caveat.** NextAuth fetches Google's OpenID discovery document when sign-in starts,
  so that one test needs outbound network. It runs in CI and skips itself on a machine that
  can't reach Google.

### Accessibility

Target: WCAG 2.1 AA. The automated audit (`@axe-core/playwright`) runs on every page in both
color schemes, including the signed-in states that only exist mid-flow (a running timer, the
submit confirmation, feedback results). Fixes from this pass:

- A **skip link** ("Skip to main content") as the first Tab stop on every page. Every `<main>`
  has the target id and `tabIndex={-1}`, so following the link moves focus, not just scroll.
- A **visible focus ring** everywhere: 2px in the accent color, which has at least 3:1 contrast
  in both themes, instead of the browser's 1px default.
- **Focus management in the submit confirmation.** Opening it focuses "Yes, submit" (described
  by the warning text), "Keep working" or Escape returns focus to "Submit", and loading the page
  never steals focus.
- The suite also checks that every page has a `<title>`. Next.js streams metadata, so after the
  submit redirect the title arrives a moment after the content; the audit waits for it rather
  than flaking.

Automated tools find a fraction of real issues. Already in place from earlier items and covered
by unit tests: labelled form controls, a `role="timer"` countdown with polite warnings at five
minutes and one minute, `role="status"` save messages, score bars hidden from assistive tech
with the number always printed, and a table alternative for the score chart. Not yet done: a
screen-reader walkthrough with NVDA/VoiceOver, and reduced-motion handling (there is no
animation yet).

## Production: Postgres on Vercel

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

### Deploying to Vercel

1. Create a Postgres database (Neon via the Vercel Marketplace works; any Postgres 14+ does).
2. Import the repo in Vercel and set the environment variables: `DATABASE_URL` (pooled),
   `DIRECT_URL` (direct), `NEXTAUTH_SECRET`, `CRON_SECRET`, and `DEMO_MODE=true` and/or the
   Google pair. In Google Cloud Console, add
   `https://<your-domain>/api/auth/callback/google` as a redirect URI.
3. Deploy. `vercel.json` runs `npm run vercel-build`: `prisma generate`, `prisma migrate
deploy`, `prisma db seed` (idempotent upserts), then `next build`. It also schedules the
   daily demo cleanup.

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

## Demo mode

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

## Project layout

```
src/
  app/            routes (pages, layouts, route handlers) with colocated tests
  auth.ts         server-side session helpers: getCurrentUser(), requireUser()
  middleware.ts   early redirect for protected routes
  components/     shared UI (auth buttons, question badges, filters, pagination, practice runner,
                  feedback panel, score trend chart)
  lib/            framework-agnostic logic: env validation, auth rules, Prisma client and
                  provider selection, demo accounts, cron auth, seed,
                  question bank filters and read model, practice session lifecycle and timer,
                  feedback (rubric, evaluators, LLM providers, output validation), history and
                  progress (aggregation, chart geometry)
  types/          module augmentation (NextAuth session shape)
  generated/      Prisma client (generated on install, git-ignored)
  test/           Vitest setup and a throwaway-database helper (SQLite file or Postgres schema)
prisma/           canonical schema, SQLite migrations, seed entry point
  postgres/       generated Postgres schema and Postgres migrations
scripts/          sync-postgres-schema.ts
vercel.json       Vercel build command and cron schedule
e2e/              Playwright specs; support/ has personas, the session-cookie fixture and axe helper
```

## License

MIT
