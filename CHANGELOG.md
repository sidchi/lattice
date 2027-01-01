# Changelog

All notable changes to Lattice are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/). Each release's section becomes its GitHub release
notes (see [Releasing](docs/releasing.md)).

## [Unreleased]

### Security

- **Prompt-injection resilience**: invisible characters (Unicode tag block, bidi controls,
  zero-width space) are removed from the model's copy of an answer and its run output,
  look-alike delimiters are defused, and the real delimiters carry a content-derived id.
  Suspicious text adds a caution to the prompt and a `feedback.injection_signals` log line,
  without changing any score. `npm run eval:injection` attacks golden answers, compares each
  with a length-matched control, and gates CI on the offline heuristic
  ([design notes](docs/prompt-injection.md)).

### Added

- **Prompt versioning and shadow evaluation**: each feedback records its prompt version; a
  candidate prompt or model can grade a sampled share of answers unseen by users, and
  `npm run eval:shadow` turns the comparison into a promote or hold verdict
  ([design notes](docs/shadow-evaluation.md)).
- **Performance budgets**: three budgets that fail CI. A bundle check (`npm run perf:bundle`)
  sums the gzipped first-load JavaScript and CSS of every route from the build manifest against
  `perf/budgets.json`; query-count tests run the `/history` and `/questions` loaders over a
  small and a large data set and assert the count is the same for both (an N+1 detector) and
  within budget; Lighthouse CI (`npm run perf:lighthouse`) loads six pages three times on the
  mobile profile, signed in and with a populated history where the page needs one, and asserts
  scores and Core Web Vitals. Measured results are in the design notes. The history page now
  sweeps expired sessions once per render instead of once per read, saving one to two queries
  ([design notes](docs/performance.md)).

- **Account data rights**: `/account` ("Account & data" on the dashboard) lets a signed-in user
  download everything stored about them as JSON (profile, sessions, answers with the question
  as it was asked, feedback and scores, review cards) and delete their account with a typed
  confirmation. Deletion is one transaction over `ON DELETE CASCADE`, tested through every
  user-owned table on SQLite and Postgres, with a schema guard that fails when a new model
  pointing at `User` does not cascade. `getCurrentUser()` now also checks the user row exists,
  so a session cookie that outlives its account (another browser, a purged demo) reads as
  signed out. No schema change ([design notes](docs/account-data.md)).

- **Question authoring**: an admin role and `/admin/questions` to create and edit questions,
  with the same validation as the seed. Questions are versioned: an edit that changes what a
  candidate sees or is graded on archives the old version, and every answer is pinned to the
  version it was asked, so sessions, example-run evidence and feedback grading keep the original
  prompt. Concurrent edits are detected rather than overwritten. The whole bank exports to JSON
  and imports with a preview that is the real writer rolled back. Admins come from
  `ADMIN_EMAILS` (bootstrap) and `npm run admin -- grant|revoke <email>`; the role is read from
  the database on every request. New `UserRole`, `User.role`, `Question.version`,
  `Answer.questionVersion` and `QuestionRevision` (a migration for each database, no backfill)
  ([design notes](docs/question-authoring.md)).

- **Runnable coding answers**: ten coding questions now carry example tests. "Run examples"
  calls the candidate's JavaScript function in a throwaway Web Worker (5 second limit, so an
  infinite loop is stopped and the example that hung is named), shows pass/fail per example, and
  saves the run with the answer. The server re-derives the stored evidence from the question's
  own examples and ties it to a fingerprint of the exact code, and the feedback prompt gets it
  as a labelled, self-reported `<execution_evidence>` block. New `CodingExample` table,
  `Question.functionName` and `Answer.runEvidence` (a migration for each database), and a
  reference solution per question in CI so a wrong expected value cannot ship
  ([design notes](docs/coding-runner.md)).

- **Observability**: structured JSON logs with request IDs (`x-request-id` is adopted or
  generated, validated, and echoed on responses), OpenTelemetry spans around routes, server
  actions, feedback jobs, evaluations, LLM calls and database queries (exported over OTLP when
  `OTEL_EXPORTER_OTLP_ENDPOINT` is set, a no-op otherwise), and latency, model-call and token
  counts stored with every evaluation (`Feedback.latencyMs`, `modelCalls`, `inputTokens`,
  `outputTokens`; a migration for each database). Answer text is never logged or traced
  ([design notes](docs/observability.md)).

- **Spaced-repetition review queue**: each scored answer feeds an SM-2-style scheduler
  (`ReviewCard`), the dashboard lists what is due for review, and "Review N questions" starts a
  session from the most overdue ones. Cards are rebuilt by replaying a user's scored answers, so
  regenerated or out-of-order feedback never double-counts, and skipped questions never count as
  lapses ([design notes](docs/review-queue.md)).

- **Asynchronous feedback**: "Get feedback" queues one `FeedbackJob` per answer and returns at
  once; a worker evaluates them after the response (Next.js `after()`), the review page shows
  progress and polls until every answer is done, and a daily cron sweep
  (`/api/cron/feedback-jobs`) drains anything left. Failed attempts retry with jittered
  exponential backoff and are dead-lettered after four, with a "try again" on the page
  ([design notes](docs/feedback.md)).

- **Feedback budgets and leases**: a per-user token bucket meters answer evaluations
  (`FEEDBACK_BUDGET_CAPACITY`, `FEEDBACK_BUDGET_REFILL_PER_HOUR`) with compare-and-set updates
  that behave the same on SQLite and Postgres, and a short-lived lease per answer so racing
  requests make one model call instead of two. Refusals say when to try again
  ([design notes](docs/feedback.md)).

- **Feedback calibration**: a hand-graded golden set of synthetic answers (including adversarial
  ones), agreement metrics (exact and within-one agreement, MAE, bias, quadratic weighted kappa)
  per dimension and category, `npm run eval:feedback` for the heuristic or any configured LLM, a
  committed heuristic report and a CI gate on its agreement
  ([design notes](docs/feedback-calibration.md)).

### Removed

- The `FeedbackLease` table: a feedback job's claim now does what the per-answer lease did. The
  migration drops it.

## [1.0.0] - 2026-12-01

First public release: every item on the v1 roadmap.

### Added

- **Question bank** of 52 system-design, behavioral and coding questions with faceted
  category, difficulty and company filters, canonical filter URLs and a public detail page
  ([#4](https://github.com/sidchi/lattice/pull/4)).
- **Timed practice sessions**: 1-3 questions under a server-owned deadline with clock-skew
  correction, autosave, a submit confirmation and lazy expiry for abandoned sessions
  ([#5](https://github.com/sidchi/lattice/pull/5)).
- **Rubric feedback**: provider-agnostic `AnswerEvaluator` with Anthropic and
  OpenAI-compatible adapters over `fetch`, schema-checked model output with one repair turn,
  and a deterministic offline evaluator as the default
  ([#6](https://github.com/sidchi/lattice/pull/6)).
- **History and progress**: score trend chart (server-rendered SVG with a table fallback),
  weak areas by rubric dimension, per-category breakdown and paged session history
  ([#7](https://github.com/sidchi/lattice/pull/7)).
- **Google sign-in** with NextAuth v4: verified emails only, JWT sessions, middleware plus
  server-side `requireUser()` checks, and an open-redirect guard
  ([#3](https://github.com/sidchi/lattice/pull/3)).
- **Demo mode**: one-click private, throwaway accounts that expire after 24 hours, capped and
  purged by a daily Vercel Cron, always scored offline
  ([#9](https://github.com/sidchi/lattice/pull/9)).
- **Postgres in production** next to SQLite in development, chosen by the `DATABASE_URL`
  scheme, with a generated Postgres schema, per-provider migrations and drift checks in CI;
  Vercel deployment config and baseline security headers
  ([#9](https://github.com/sidchi/lattice/pull/9)).
- **End-to-end and accessibility tests**: Playwright against the production build and a real
  database, axe audits (WCAG 2.1 AA) of every page in light and dark mode, a skip link,
  visible focus rings and keyboard-only practice ([#8](https://github.com/sidchi/lattice/pull/8)).
- **Data model**: Prisma 7 schema for users, questions, companies, practice sessions, answers
  and per-dimension feedback scores, with an idempotent, validated seed
  ([#2](https://github.com/sidchi/lattice/pull/2)).
- **Project scaffold**: Next.js 15 App Router, TypeScript strict, Tailwind CSS v4, ESLint,
  Prettier, Vitest and GitHub Actions CI ([#1](https://github.com/sidchi/lattice/pull/1)).
- **Release polish**: README walkthrough with screenshots, architecture diagrams, design
  notes split into `docs/`, a reproducible screenshot tour (`npm run screenshots`), this
  changelog and a tag-driven release workflow.

### Fixed

- `/api/health` reports the real package version. It read `npm_package_version`, which is
  only set when the server is started through npm, and fell back to `0.1.0` otherwise.

[Unreleased]: https://github.com/sidchi/lattice/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/sidchi/lattice/releases/tag/v1.0.0
