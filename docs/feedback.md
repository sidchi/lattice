# Answer feedback

[← Lattice docs](README.md)

Once a session is submitted, "Get feedback" scores every answer against the rubric for its
category and stores the result. Each answer gets a 1-5 score per dimension with a comment, a
short summary, and an overall score. The request only queues the work; a worker evaluates the
answers after the response is sent, and the review page shows progress until they are done.

```
 review page ──"Get feedback"──▶ requestFeedbackAction ──▶ enqueueSessionFeedback      (jobs.ts)
                                  (requireUser, zod)          │ submitted sessions only, owner-scoped
                                                              │ skip answers with feedback or a pending job
                                                              │ take 1 token per answer that needs the model
                                                              ▼ one FeedbackJob per answer → QUEUED
                                 redirect to the review ◀── kickFeedbackWorker: after(response) ─┐
                                                                                                 │
 FeedbackProgress ──poll 1.5 s──▶ GET /practice/:id/feedback ── kick while pending ─────────────┤
 router.refresh() on change        (owner-scoped progress)                                       │
                                  /api/cron/feedback-jobs (daily sweep, any user) ───────────────┤
                                                                                                 ▼
                                             runFeedbackJobs (worker.ts): claim due jobs (one winner each)
                                                              │ empty answers: fixed score, no model call
                                                              ▼
                         AnswerEvaluator.evaluate(question, answer, rubric)   up to 3 at a time
                         ├─ LlmEvaluator ── prompt.ts ──▶ ChatModel ──▶ Anthropic Messages API
                         │      ▲ output.ts: extract JSON,      └─────▶ OpenAI-compatible Chat API
                         │      │ validate vs. rubric, 1 repair try      (OpenAI, Ollama, vLLM, …)
                         └─ HeuristicEvaluator (offline default, deterministic)
                                                              │
                         overall = rubric-weighted mean ──▶ Feedback + FeedbackScore rows
                         job → SUCCEEDED, or QUEUED with backoff, or DEAD after 4 attempts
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
- **Prompt injection is contained, not ignored.** Invisible characters are removed, the answer is
  fenced in delimiters it cannot forge, and the system prompt says to treat it as data. The worst a
  successful injection can do is inflate the scores on the attacker's own answer, which only that
  user sees. [Prompt-injection resilience](prompt-injection.md) covers the layers and how they are
  measured.
- **Resilient transport.** Per-request timeout, bounded retries with jittered exponential backoff
  for 429/5xx and network errors (honoring `Retry-After`), no retries on 4xx or after the caller
  cancels, and an overall per-answer budget.
- **Requests never wait on the model.** "Get feedback" charges the budget, writes one
  `FeedbackJob` per answer and redirects back to the review, which says "Generating feedback for
  2 answers…" and polls a small JSON endpoint. The page refreshes as each answer finishes, so
  feedback appears one answer at a time. Without JavaScript, a reload shows the same thing.
- **The queue is a table.** `FeedbackJob` holds `status` (`QUEUED`, `RUNNING`, `SUCCEEDED`,
  `DEAD`), `attempts`, `runAt` (when the next attempt may start), the claim (`lockedBy`,
  `lockedUntil`) and `lastError`. A worker claims a due job with a conditional
  `UPDATE … WHERE status = 'QUEUED' AND runAt <= now` (or a lapsed lock), so any number of
  workers can run at once and each job still runs once. Every later write is scoped to the
  claiming worker, so a worker that outlived its lock can't overwrite its successor.
- **Who runs the worker.** Nothing runs on a timer per request. The action schedules a run for
  its session with Next.js `after()`, which executes once the redirect has been sent (Vercel
  keeps the function alive for it). Each progress poll and each render of the review page kicks
  the session's worker again while anything is pending, which is how a retry whose backoff has
  elapsed gets picked up. A daily cron sweep (`/api/cron/feedback-jobs`) drains whatever nobody
  is watching, such as a retry scheduled after the user closed the tab.
- **Retries with backoff, then a dead letter.** A failed attempt (the evaluator has already
  retried transient HTTP errors itself) goes back to `QUEUED` with `runAt` pushed out by an
  exponential backoff with jitter: about 15 seconds, then 1 minute, then 4. After four attempts
  the job is `DEAD`, keeps its `lastError` for operators, and the page says feedback couldn't be
  generated, with the button to try again; asking again starts a fresh job. The claim counts the
  attempt, so a job whose worker keeps crashing runs out of tries too, and one that crashed on
  its last attempt is dead-lettered by the next worker instead of staying `RUNNING` forever.
- **Idempotent, partial, race-safe.** Answers that already have feedback are skipped unless the
  user regenerates. Each answer is its own job, so one failure doesn't hold up the others and a
  retry only re-runs the failure. A failed regenerate keeps the previous feedback, and the page
  says the shown feedback is the previous one.
- **One evaluation per answer at a time.** `FeedbackJob.answerId` is unique: requesting
  feedback creates the answer's job or resets a finished one with
  `UPDATE … WHERE status IN ('SUCCEEDED', 'DEAD')`, so of two racing requests exactly one queues
  it and the other sees it pending. A pending job is never reset, so regenerating mid-evaluation
  waits for the current run. `Feedback.answerId` stays unique as the backstop: if two inserts
  still race (a worker whose lock lapsed during a very slow call), the loser is a no-op.
- **Metered per user, at enqueue.** Every answer queued for the model costs one token from a
  per-user token bucket (`FeedbackBudget`): a burst of `FEEDBACK_BUDGET_CAPACITY` (default 9,
  three full sessions), refilling continuously at `FEEDBACK_BUDGET_REFILL_PER_HOUR` (default 20,
  one every three minutes). Skipped, already-pending and empty answers are free, and so are a
  job's retries. A request is charged up front for all its answers or refused as a whole; a
  refusal queues nothing and redirects with `?feedback=rate_limited&retryAt=…`, and the page
  says "try again in about 7 minutes". The time is relative, so it reads correctly in every time
  zone with no client code. The charge comes before the enqueue, so no worker ever runs a job
  nobody paid for; if a racing request queues an answer first, the loser gives that token back.

Trade-offs worth discussing:

- **A table, not a broker.** SQS, Redis or a hosted queue would add infrastructure, a second
  source of truth and a dual-write problem (the job and the session live in different systems).
  A job row is written next to the data it describes, is visible to the review page with a plain
  join, and is claimed with the same compare-and-set SQL on SQLite and Postgres. The cost is
  polling (`runAt` index scans) instead of push delivery, which is noise at this volume. At much
  higher volume the same shape moves to `SELECT … FOR UPDATE SKIP LOCKED` on Postgres or to a
  real queue, with the job table kept as the status record.
- **`after()` plus polling instead of a long-running worker.** Serverless has no always-on
  process. Running the session's jobs right after the response gives near-synchronous latency
  for the common case with no extra infrastructure; the poll-time kick handles retries while
  the user is watching, and the cron sweep handles the rest. The weak spot is a retry nobody is
  watching: on the Hobby plan crons run at most daily, so it may wait until the sweep. On a paid
  plan, schedule `/api/cron/feedback-jobs` every minute and that gap closes.
- **Why poll, not stream?** Server-sent events would push results sooner, but would hold a
  function open for the whole evaluation and still need the job table to survive reconnects.
  A 1.5-second poll of an indexed, owner-scoped query is cheap, works through any proxy, backs
  off on errors, and stops as soon as nothing is pending.
- **The job replaced the lease.** The synchronous path (roadmap item 12) leased each answer
  for the length of a request. The job's claim is the same idea (a row with an expiry, taken over when
  it lapses) with a durable outcome attached, so the lease table was dropped rather than kept as
  a second mechanism.
- **Retries are free, and capped.** Users pay once per request; the worker's retries are the
  system's problem. Four attempts, each with the evaluator's own bounded HTTP retries inside,
  bound the worst case to a known number of provider calls per token spent.
- **Why a token bucket, and why in the database?** A bucket allows a natural burst (a whole
  session at once) and then paces at a steady rate, which fixed windows don't: they allow
  double the limit across a window boundary. The state is two columns, balance and timestamp;
  the balance is derived from elapsed time, so nothing runs on a timer. It lives in the
  application database rather than Redis because serverless instances share nothing else and
  the app has no other infrastructure. The cost is one extra read and write per request, which
  is noise next to a model call.
- **Compare-and-set instead of row locks.** The budget is read, recomputed in TypeScript and
  written back with `UPDATE … WHERE version = ?`; a lost race retries from a fresh read (up to
  five times, then it fails closed with a one-second retry). That is the same SQL on SQLite and
  Postgres, holds no lock across application code, and is safe under a pooled connection.
  `SELECT … FOR UPDATE` would be simpler on Postgres alone but does not exist on SQLite.
- **Charge before calling, no refunds for failures.** Tokens are taken when the work is queued
  and are not returned if the evaluation fails. A failed call may still have cost money (a
  timeout after the provider did the work, an invalid reply plus its repair turn), and refunds
  would let a failing provider be hammered at no cost. The only refund is for an answer whose
  job a racing request queued first, where no work was started at all.
- **Demo accounts are metered too**, although they only ever get the free heuristic. It bounds
  CPU and database writes from accounts anyone can create, and keeps one code path.
- **Claims are rows, not advisory locks.** Postgres advisory locks are session-scoped, which
  breaks under transaction-mode poolers (Neon, PgBouncer) and doesn't exist on SQLite. A claim
  with an expiry works everywhere and survives a crashed function without cleanup jobs.
- **How good are the scores?** Measured, not assumed: [Feedback calibration](feedback-calibration.md)
  runs any evaluator over a hand-graded golden set and reports agreement. The offline heuristic
  is measurably lenient and rewards vocabulary, which is why the UI labels it as keyword coverage.
- **Scores from different evaluators aren't comparable.** The evaluator id and rubric version are
  stored with every row, and `/history` can narrow progress to one evaluator.
