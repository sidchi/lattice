# Lattice

[![CI](https://github.com/sidchi/lattice/actions/workflows/ci.yml/badge.svg)](https://github.com/sidchi/lattice/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/sidchi/lattice?sort=semver)](https://github.com/sidchi/lattice/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Interview practice platform: a curated question bank, timed mock interviews, and rubric-based
AI feedback that tracks your weak areas over time.

![History and progress: score trend, focus areas and past sessions](docs/screenshots/history-dark.png)

Most interview prep tools are flashcards. Real interviews are timed, open-ended and judged
against an unwritten rubric. Lattice makes that rubric explicit: you answer under time
pressure, get scored on the dimensions an interviewer uses, and see which dimensions keep
costing you.

**Highlights**

- Server-owned timers with clock-skew correction, autosave and lazy expiry, so a closed laptop
  still ends up with a correctly submitted session.
- Provider-agnostic LLM scoring (Anthropic, or any OpenAI-compatible server such as Ollama)
  with schema-checked output, one repair turn and a deterministic offline fallback.
- Google sign-in, plus a one-click demo that creates a private, expiring account.
- SQLite for a zero-setup clone, Postgres in production, with the whole test suite running on
  both in CI.
- Playwright end-to-end tests and axe accessibility audits (WCAG 2.1 AA) of every page, in
  light and dark mode.

## Walkthrough

Every image below is produced by a scripted tour of the real app (`npm run screenshots`),
using sample answers and the offline evaluator.

**1. Browse the question bank.** 52 system-design, behavioral and coding questions with
faceted filters. Filters live in the URL, so every view is linkable, and each option shows
how many questions it would return.

![Question bank filtered to system design](docs/screenshots/question-bank.png)

**2. Pick a question and start a timed mock interview.** Each question has a time box (45
minutes for system design, 8 for a behavioral answer). Browsing needs no account; practicing
does, or you can try the demo.

| Question detail                                               | Sign in or try the demo                      |
| ------------------------------------------------------------- | -------------------------------------------- |
| ![Question detail page](docs/screenshots/question-detail.png) | ![Sign-in page](docs/screenshots/signin.png) |

**3. Answer against the clock.** The countdown comes from the server's deadline. Work is
autosaved every 15 seconds, on question switch and on demand, and time spent is measured per
question.

![A practice session in progress](docs/screenshots/practice-session.png)

**4. Get rubric feedback.** Each answer is scored 1-5 on every dimension of its category's
rubric, with a comment per dimension. The overall score is a rubric-weighted mean computed by
Lattice, not by the model, so it is reproducible. Evaluation runs in the background: the page
shows progress and fills in each answer as it finishes, and failed attempts are retried.

![Rubric feedback on a submitted answer](docs/screenshots/feedback.png)

**5. Track progress.** History shows the score trend, the rubric dimensions that most need
work (each linked to questions that exercise it), a per-category breakdown and every past
session. The dashboard shows a snapshot.

| History                                               | Dashboard                                    |
| ----------------------------------------------------- | -------------------------------------------- |
| ![History and progress](docs/screenshots/history.png) | ![Dashboard](docs/screenshots/dashboard.png) |

## Architecture

```mermaid
flowchart TB
    browser([Browser])

    subgraph app["Next.js 15 app: one deployment"]
        mw["middleware.ts<br/>cookie-only redirect (Edge)"]
        pages["Server components<br/>/questions · /practice · /history · /dashboard"]
        runner["PracticeRunner (client)<br/>countdown · autosave"]
        poller["FeedbackProgress (client)<br/>polls while feedback is pending"]
        actions["Server actions<br/>save · submit · request feedback"]
        routes["Route handlers<br/>/api/auth · /api/health · /api/cron<br/>/practice/:id/feedback (progress)"]
        worker["Feedback worker<br/>after() the response · cron sweep"]
        lib["src/lib — domain logic, no framework imports<br/>auth · questions · practice · feedback · history · env"]
    end

    db[("Prisma 7<br/>SQLite in dev · Postgres in prod")]
    google["Google OAuth"]
    eval["AnswerEvaluator<br/>LLM (Anthropic / OpenAI-compatible)<br/>or offline heuristic"]

    browser --> mw --> pages
    pages --> runner
    pages --> poller
    runner -- "autosave, submit" --> actions
    poller -- "poll" --> routes
    actions -. "kick" .-> worker
    routes -. "kick" .-> worker
    worker --> lib
    browser --> routes
    pages --> lib
    actions --> lib
    routes --> lib
    lib --> db
    lib --> eval
    routes --> google
```

Pages and actions parse input, call one service in `src/lib` and render. Services take their
dependencies (database, clock, evaluator) as arguments and are tested against a real
throwaway database. [docs/architecture.md](docs/architecture.md) has the full request
sequence for a practice session and the production deployment diagram.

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
| Hosting       | Vercel (`vercel.json`), daily crons: demo purge, job sweep   |

## Getting started

Requires Node.js 20.18+ (CI uses the version in `.nvmrc`).

```bash
npm ci
cp .env.example .env.local   # optional; DATABASE_URL defaults to file:./dev.db
npm run db:deploy            # create the SQLite database from prisma/migrations
npm run db:seed              # load the question bank (safe to re-run)
npm run dev                  # http://localhost:3000
```

Health check: `curl localhost:3000/api/health` (reports the running version).

The fastest way to click around: put `DEMO_MODE=true` and a `NEXTAUTH_SECRET`
(`openssl rand -base64 32`) in `.env.local`, then choose "Try the demo" on `/signin`. Scores
come from the offline evaluator until you configure an LLM provider (`LLM_PROVIDER`,
`LLM_API_KEY`, `LLM_MODEL`; see `.env.example` and [Answer feedback](docs/feedback.md)).

### Enabling Google sign-in

Sign-in is off until it is configured; `/signin` then shows setup instructions instead of the
Google button.

1. In Google Cloud Console, create an **OAuth client ID** of type _Web application_.
2. Add the authorized redirect URI `http://localhost:3000/api/auth/callback/google`.
3. Put `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and a `NEXTAUTH_SECRET`
   (`openssl rand -base64 32`) in `.env.local` and restart `npm run dev`.

Env validation refuses a half-configured setup (only one Google credential, or Google without a
secret) at startup rather than at the first sign-in.

### Managing questions

Set `ADMIN_EMAILS` (comma-separated) in `.env.local` and sign in with Google: those addresses
become admins and get **Manage questions** on the dashboard (`/admin/questions`) to create and
edit questions and to import or export the bank as JSON. Edits are versioned, so answers already
given keep the question as it was asked ([design notes](docs/question-authoring.md)). To grant or
revoke the role later: `npm run admin -- grant|revoke you@example.com`.

To deploy, see [Production: Postgres on Vercel](docs/production.md).

## Scripts

| Script                     | What it does                                                                              |
| -------------------------- | ----------------------------------------------------------------------------------------- |
| `npm run dev`              | Dev server                                                                                |
| `npm run build`            | Production build                                                                          |
| `npm run lint`             | ESLint                                                                                    |
| `npm run format[:check]`   | Prettier (write / verify)                                                                 |
| `npm run typecheck`        | `tsc --noEmit`                                                                            |
| `npm test`                 | Unit tests (`npm run test:coverage` for v8 coverage)                                      |
| `npm run check`            | Everything CI runs except the build and E2E                                               |
| `npm run e2e`              | Playwright end-to-end + accessibility suite                                               |
| `npm run e2e:prepare`      | Rebuild the E2E database (the suite runs it itself)                                       |
| `npm run e2e:report`       | Open the last E2E HTML report                                                             |
| `npm run screenshots`      | Regenerate `docs/screenshots` (after `npm run build`)                                     |
| `npm run perf:bundle`      | Check gzipped first-load JS and CSS per route (after `npm run build`)                     |
| `npm run perf:lighthouse`  | Lighthouse CI on six pages (after `npm run build`; [budgets](docs/performance.md))        |
| `npm run eval:feedback`    | Measure an evaluator against the golden set ([calibration](docs/feedback-calibration.md)) |
| `npm run eval:injection`   | Attack an evaluator and measure score lift ([injection](docs/prompt-injection.md))        |
| `npm run eval:shadow`      | Decide whether a shadow candidate can be promoted ([shadow](docs/shadow-evaluation.md))   |
| `npm run db:migrate`       | Create a migration after editing the Prisma schema                                        |
| `npm run db:deploy`        | Apply committed migrations                                                                |
| `npm run db:seed`          | Upsert the question bank                                                                  |
| `npm run admin`            | Grant or revoke the admin role: `-- grant                                                 | revoke <email>` |
| `npm run db:reset`         | Drop, re-migrate and re-seed the dev database                                             |
| `npm run db:studio`        | Browse data in Prisma Studio                                                              |
| `npm run db:sync-postgres` | Regenerate `prisma/postgres/schema.prisma`                                                |
| `npm run vercel-build`     | Vercel's build: generate, migrate, seed, `next build`                                     |

## Design notes

Each feature has a short design doc covering how it works and the trade-offs worth
discussing: what was chosen, what it costs, and what would change at larger scale.

| Doc                                                  | Covers                                                                      |
| ---------------------------------------------------- | --------------------------------------------------------------------------- |
| [Architecture](docs/architecture.md)                 | Components, a practice session end to end, deployment                       |
| [Data model](docs/data-model.md)                     | Schema, rubric scores as rows, idempotent seed                              |
| [Question bank](docs/question-bank.md)               | URL-as-state filters, canonical URLs, faceted counts, paging                |
| [Practice sessions](docs/practice-sessions.md)       | Server-owned clock, lazy expiry, race-safe idempotent writes                |
| [Answer feedback](docs/feedback.md)                  | Rubrics as data, provider adapters, untrusted model output, retries         |
| [Feedback calibration](docs/feedback-calibration.md) | Hand-graded golden set, agreement metrics, a CI gate on the heuristic       |
| [Prompt injection](docs/prompt-injection.md)         | Prompt hardening, attack suite, what is not protected                       |
| [Shadow evaluation](docs/shadow-evaluation.md)       | Prompt versions, unseen candidate grading, promotion criteria               |
| [History and progress](docs/history.md)              | Weak areas as a `GROUP BY`, comparing like with like, an honest chart       |
| [Review queue](docs/review-queue.md)                 | SM-2 scheduling rebuilt by replaying history, a due queue on the dashboard  |
| [Authentication](docs/authentication.md)             | NextAuth JWT sessions, two layers of protection, open-redirect guard        |
| [Demo mode](docs/demo-mode.md)                       | Throwaway accounts without an auth bypass, expiry, cost and abuse limits    |
| [Production](docs/production.md)                     | SQLite and Postgres from one schema, pooling, migrating during the build    |
| [Testing](docs/testing.md)                           | E2E without completing Google OAuth, accessibility, the screenshot tour     |
| [Observability](docs/observability.md)               | JSON logs with request IDs, OpenTelemetry spans, latency and tokens stored  |
| [Coding runner](docs/coding-runner.md)               | A Web Worker runner with a time limit, example tests, evidence for feedback |
| [Question authoring](docs/question-authoring.md)     | Admin role, versioned questions that old answers keep, JSON import/export   |
| [Account data rights](docs/account-data.md)          | Export everything stored about a user, cascading deletion, stale sessions   |
| [Performance budgets](docs/performance.md)           | Bundle budget, query counts that cannot scale with data, Lighthouse CI      |
| [Releasing](docs/releasing.md)                       | Versioning, changelog, tag-driven GitHub releases                           |

## Project layout

```
src/
  app/            routes (pages, layouts, route handlers) with colocated tests
  auth.ts         server-side session helpers: getCurrentUser(), requireUser()
  middleware.ts   early redirect for protected routes
  instrumentation.ts  registers the OpenTelemetry exporter when an OTLP endpoint is set
  components/     shared UI (auth buttons, question badges, filters, pagination, practice runner,
                  feedback panel and progress, score trend chart)
  lib/            framework-agnostic logic: env validation, auth rules, Prisma client and
                  provider selection, demo accounts, cron auth, seed,
                  question bank filters and read model, practice session lifecycle and timer,
                  feedback (rubric, evaluators, LLM providers, output validation, calibration,
                  job queue and worker), spaced-repetition review queue, history and
                  progress (aggregation, chart geometry), observability (logger, request context,
                  tracing, query hook), changelog parsing for releases
  types/          module augmentation (NextAuth session shape)
  generated/      Prisma client (generated on install, git-ignored)
  test/           Vitest setup and a throwaway-database helper (SQLite file or Postgres schema)
prisma/           canonical schema, SQLite migrations, seed entry point
  postgres/       generated Postgres schema and Postgres migrations
scripts/          sync-postgres-schema.ts, release-notes.ts, eval-feedback.ts
e2e/              Playwright specs; support/ has personas, the session-cookie fixture and axe
                  helper; screenshots/ has the README screenshot tour
docs/             design notes and screenshots
vercel.json       Vercel build command and cron schedule
```

## Status

v1.0 covers everything on the original [roadmap](ROADMAP.md); [CHANGELOG.md](CHANGELOG.md)
lists what shipped in each release.

## License

[MIT](LICENSE)
