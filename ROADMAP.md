# Roadmap — lattice

Interview practice platform built from scratch (Next.js 15 App Router, TypeScript, NextAuth with Google OAuth, Prisma). Each item is one PR. The daily pipeline takes the first unchecked item.

- [x] 1. Scaffold: Next.js 15 + TypeScript, Tailwind, ESLint/Prettier, Vitest, GitHub Actions CI (lint, type-check, test, build), README, .env.example
- [x] 2. Data model: Prisma schema (User, Question, Session, Answer, Feedback), SQLite for dev, seed script with ~50 system-design, behavioral and coding questions
- [x] 3. Auth: NextAuth with Google OAuth, protected routes, session handling, tests with a mocked provider
- [x] 4. Question bank: browse and filter by category, difficulty and company; question detail page
- [x] 5. Practice session: timed mock interview flow, answer editor, save progress, submit
- [x] 6. AI feedback: provider-agnostic LLM interface that scores answers against a rubric (mocked in tests)
- [x] 7. History and progress: past sessions, scores over time, weak-area summary
- [x] 8. E2E tests (Playwright) for sign-in, practice flow and results; accessibility pass
- [x] 9. Production: Postgres via Prisma, Vercel deploy config, demo mode without sign-in
- [x] 10. Polish: screenshots, architecture diagram, README walkthrough, v1.0 release

## Phase 2

v1.0 shipped every item above. Phase 2 deepens what a reviewer would probe first: whether the
AI feedback can be trusted, how the system behaves under load and abuse, and what it takes to
operate. Numbering continues from v1 so every item keeps a unique number.

- [x] 11. Evaluator calibration: a human-graded golden set of synthetic answers per category, agreement metrics (exact and within-one agreement, MAE, bias, quadratic weighted kappa) per dimension and category, `npm run eval:feedback` against any configured evaluator with Markdown/JSON reports, and a CI gate on the offline heuristic
- [x] 12. Feedback budgets and leases: per-user token-bucket rate limit on feedback and regenerate (portable across SQLite and Postgres), a short-lived per-answer evaluation lease so racing requests never pay for two model calls, clear "try again at" UX
- [x] 13. Asynchronous feedback: a feedback job table drained by a worker route (Vercel Cron and on-demand), retries with backoff and a dead-letter state, status polling on the review page, so requests no longer wait on the model
- [x] 14. Spaced-repetition review queue: schedule questions for re-practice from feedback scores (SM-2-style intervals), "Due for review" on the dashboard, start a session from due questions
- [x] 15. Observability: structured JSON logs with request IDs, OpenTelemetry traces around server actions, database queries and LLM calls, token and latency accounting stored with each evaluation
- [x] 16. Runnable coding answers: an in-browser JavaScript runner in a Web Worker with a time limit, example tests per coding question in the seed, test results passed to the evaluator as evidence
- [x] 17. Question authoring: an admin role, create and edit questions with validation, question versions so past answers keep the prompt they were asked, JSON import/export
- [x] 18. Account data rights: export all sessions, answers and feedback as JSON; self-service account deletion with cascade tests on both databases
- [x] 19. Performance budgets: Lighthouse CI on key pages, a JavaScript bundle budget, query-count assertions for the history and question-bank pages, documented results

## Phase 3

Phase 2 made the feedback measurable and the service operable. Phase 3 takes the next questions a
reviewer would ask: can a candidate game the grader, can a prompt change be shipped safely, and
would you know it was unhealthy before a user told you.

- [x] 20. Prompt-injection resilience: strip invisible text, unforgeable per-answer prompt fences, look-alike tag neutralizing, injection signals in telemetry, an attack suite measured against a length-matched control (`npm run eval:injection`) and a CI gate
- [x] 21. Prompt versioning and shadow evaluation: store the prompt and rubric version with each evaluation, run a candidate evaluator in shadow on a sampled share of jobs without showing its output, and an agreement report that decides promotion
- [ ] 22. Security headers: nonce-based Content-Security-Policy, HSTS and related headers, a network-denied coding runner worker, E2E assertions of no CSP violations, documented threat model
- [ ] 23. Service objectives: readiness checks, SLOs for feedback latency, queue age and failure rate computed from the job table, burn-rate alert rules and an incident runbook
- [ ] 24. Load test on Postgres: k6 scenarios for browsing and feedback submission with a stub model of configurable latency, connection-pool sizing, documented throughput and p95/p99
- [ ] 25. Data retention: a scheduled, dry-runnable purge of finished feedback jobs, expired demo data and abandoned sessions, with per-table policy and cascade tests on both databases
- [ ] 26. Follow-up interviewer: after submission the evaluator asks up to two probing questions about the weakest dimension, answers are graded in context, with per-user budgets
