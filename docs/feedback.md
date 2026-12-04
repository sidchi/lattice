# Answer feedback

[← Lattice docs](README.md)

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
  create, never reach the paid model (see [Demo mode](demo-mode.md)); real users still want a
  per-user budget before a large public launch.
- **How good are the scores?** Measured, not assumed: [Feedback calibration](feedback-calibration.md)
  runs any evaluator over a hand-graded golden set and reports agreement. The offline heuristic
  is measurably lenient and rewards vocabulary, which is why the UI labels it as keyword coverage.
- **Scores from different evaluators aren't comparable.** The evaluator id and rubric version are
  stored with every row, and `/history` can narrow progress to one evaluator.
