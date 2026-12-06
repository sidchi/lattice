# Answer feedback

[← Lattice docs](README.md)

Once a session is submitted, "Get feedback" scores every answer against the rubric for its
category and stores the result. Each answer gets a 1-5 score per dimension with a comment, a
short summary, and an overall score.

```
 review page ──"Get feedback"──▶ requestFeedbackAction ──▶ generateSessionFeedback
                                  (requireUser, zod)          │ submitted sessions only, owner-scoped
                                                              │ skip answers that already have feedback
                                                              │ lease each answer (leased elsewhere → in progress)
                                                              │ take 1 token per model call from the user's bucket
                                                              ▼ (empty answers: fixed score, no call, no token)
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
- **One model call per answer at a time.** Before evaluating, a request leases each answer: an
  `INSERT` into `FeedbackLease`, keyed by answer id, so exactly one racer wins. The loser reports
  the answer as `in_progress` ("refresh in a moment") instead of paying for a duplicate call.
  Leases are released in a `finally`; one left behind by a crashed request expires after two
  minutes (longer than the 90-second evaluation budget) and is taken over with a conditional
  `UPDATE … WHERE expiresAt <= now`. Release is holder-scoped, so a slow request whose lease
  was taken over cannot free the new holder's. After leasing, the request re-checks for feedback
  a racer stored in the meantime, which closes the window between the first check and the lease.
- **Metered per user.** Every evaluation that reaches the evaluator costs one token from a
  per-user token bucket (`FeedbackBudget`): a burst of `FEEDBACK_BUDGET_CAPACITY` (default 9,
  three full sessions), refilling continuously at `FEEDBACK_BUDGET_REFILL_PER_HOUR` (default 20,
  one every three minutes). Skipped, leased-elsewhere and empty answers are free. A request is
  charged up front for all its answers or refused as a whole; a refusal consumes nothing and
  redirects with `?feedback=rate_limited&retryAt=…`, and the page says "try again in about 7
  minutes". The time is relative, so it reads correctly in every time zone with no client code.

Trade-offs worth discussing:

- **Synchronous evaluation.** The request waits for the model (seconds per answer, in parallel,
  at most three answers). That keeps the architecture to one process and no queue. At real scale
  this becomes a job queue with status polling or streaming, and the idempotent, per-answer
  service is already the shape a worker needs.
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
- **Charge before calling, no refunds.** Tokens are taken before the model is called and are
  not returned if the call fails. A failed call may still have cost money (a timeout after the
  provider did the work, an invalid reply plus its repair turn), and refunds would let a
  failing provider be hammered at no cost. The defaults leave room for a few retries.
- **Demo accounts are metered too**, although they only ever get the free heuristic. It bounds
  CPU and database writes from accounts anyone can create, and keeps one code path.
- **Leases are rows, not advisory locks.** Postgres advisory locks are session-scoped, which
  breaks under transaction-mode poolers (Neon, PgBouncer) and doesn't exist on SQLite. A row
  with an expiry works everywhere and survives a crashed function without cleanup jobs.
- **How good are the scores?** Measured, not assumed: [Feedback calibration](feedback-calibration.md)
  runs any evaluator over a hand-graded golden set and reports agreement. The offline heuristic
  is measurably lenient and rewards vocabulary, which is why the UI labels it as keyword coverage.
- **Scores from different evaluators aren't comparable.** The evaluator id and rubric version are
  stored with every row, and `/history` can narrow progress to one evaluator.
