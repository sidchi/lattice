# Architecture

[← Lattice docs](README.md)

Lattice is one Next.js 15 application: server components render every page, server actions
and route handlers are the only write paths, and everything with a rule in it lives in
framework-agnostic modules under `src/lib`. There is no separate API server, message broker or cache:
feedback runs asynchronously from a job table in the same database (see
[Answer feedback](feedback.md)). That is deliberate for a single-user practice tool, and each
place where scale would change the design is called out in the per-feature docs.

## Components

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

- **Two layers of authorization.** Middleware turns anonymous visitors away early using only
  the cookie. The real check is `requireUser()` inside every page and action, and ownership is
  part of every query. See [Authentication](authentication.md).
- **`src/lib` is the application.** Pages and actions parse input, call one service function
  and render. The services take a Prisma client (and a clock or evaluator where it matters),
  so they are tested against a real throwaway database rather than mocks.
- **One seam per external dependency.** `UserStore` for identities, `AnswerEvaluator` and
  `ChatModel` for scoring, `DATABASE_URL`'s scheme for the database provider. Each has an
  offline implementation, so a fresh clone runs end to end with no accounts or keys.

## A practice session, end to end

```mermaid
sequenceDiagram
    autonumber
    actor U as Candidate
    participant R as PracticeRunner (browser)
    participant A as Server actions
    participant S as practice / feedback services
    participant DB as Database
    participant E as AnswerEvaluator

    U->>A: Start (question, or category + difficulty)
    A->>S: startSession(user, questions)
    S->>DB: PracticeSession IN_PROGRESS, startedAt, timeLimitSec, empty answers
    A-->>R: redirect /practice/:id (deadline + server time)
    R->>R: countdown from the server deadline, clock skew removed
    loop every 15 s while dirty, on question switch, on "Save now"
        R->>A: save(drafts with measured time spent)
        A->>S: saveProgress — rejected after deadline + 30 s grace
        S->>DB: transaction, status re-checked
    end
    U->>R: Submit (or the timer reaches zero)
    R->>A: submit(final drafts)
    A->>S: submitSession — UPDATE … WHERE status = IN_PROGRESS (one-way, idempotent)
    A-->>U: redirect to the read-only review
    U->>A: Get feedback
    A->>S: enqueueSessionFeedback (skips answers already scored or already queued)
    S->>DB: take N tokens from the user's bucket (compare-and-set) — short → "try again in …"
    S->>DB: one FeedbackJob per answer: INSERT, or reset a finished one (one winner)
    A-->>U: redirect to the review at once: "Generating feedback…"
    Note over A,S: after the response (Next.js after)
    par each due job, claimed with UPDATE … WHERE due (one winner)
        S->>E: evaluate(question, answer, rubric)
        E-->>S: per-dimension scores, validated against the rubric
        S->>DB: Feedback + FeedbackScore rows, job SUCCEEDED (or retry with backoff, or DEAD)
    end
    loop every 1.5 s while anything is pending
        R->>A: GET /practice/:id/feedback (progress; kicks due retries)
    end
    R-->>U: page refreshes as answers finish: scores, comments, overall
```

Details and trade-offs: [Practice sessions](practice-sessions.md),
[Answer feedback](feedback.md), [History and progress](history.md).

## Deployment

```mermaid
flowchart LR
    user([Visitor]) --> edge

    subgraph vercel["Vercel"]
        fn["Next.js serverless functions<br/>pg pool of 5 per instance"]
        edge["Edge middleware"]
        cron["Vercel Cron (daily)<br/>demo purge · feedback sweep"]
    end

    subgraph pg["Postgres (e.g. Neon)"]
        pooled[("pooled endpoint<br/>DATABASE_URL")]
        direct[("direct endpoint<br/>DIRECT_URL")]
    end

    build["vercel-build<br/>prisma generate → migrate deploy → seed → next build"]

    edge --> fn
    fn --> pooled
    cron -- "Bearer CRON_SECRET" --> fn
    build -- "migrations take advisory locks" --> direct
    fn --> google["Google OAuth"]
    fn -. "optional, never for demo users" .-> llm["LLM provider"]
```

The same code runs on SQLite locally: `DATABASE_URL`'s scheme selects the Prisma schema,
migrations and driver adapter. See [Production](production.md) and [Demo mode](demo-mode.md).

## Where to look

| You want to change…            | Start in                                                       |
| ------------------------------ | -------------------------------------------------------------- |
| A page or its layout           | `src/app/<route>/page.tsx`, `src/components/`                  |
| Who can see or change what     | `src/auth.ts`, `src/lib/auth/`, ownership in each query        |
| Session timing rules           | `src/lib/practice/` (`timer.ts`, `service.ts`)                 |
| Rubrics, prompts or a provider | `src/lib/feedback/` (`rubric.ts`, `prompt.ts`, `providers.ts`) |
| Progress maths or the chart    | `src/lib/history/` (`progress.ts`, `chart.ts`)                 |
| The schema                     | `prisma/schema.prisma`, then [Production](production.md)       |
| Configuration                  | `src/lib/env.ts`, `.env.example`                               |
