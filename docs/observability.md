# Observability

[← Lattice docs](README.md)

Lattice answers three operational questions without a vendor agent: _what happened to this
request_ (logs with a request ID), _where did the time go_ (OpenTelemetry traces), and _what
did this answer cost_ (latency and tokens stored with every evaluation). All three share one
vocabulary, so a log line, a span and a database row can be joined.

```
 request ──▶ observeRoute / observeAction ──┬─ request id (x-request-id, adopted or generated)
                                            ├─ AsyncLocalStorage request context ◀── countQuery()
                                            └─ server span  "GET /api/cron/feedback-jobs"
                                                  └─ feedback.job            (worker.ts)
                                                        └─ feedback.evaluate (service.ts)  ──▶ latency, calls, tokens
                                                              ├─ llm.complete  (attempt 1)       stored on Feedback
                                                              └─ llm.complete  (repair attempt)
                                                  └─ db SELECT / db UPDATE …  (Prisma query events)
 logger.info(…) ──▶ one JSON line: time, level, message, requestId, traceId, spanId, fields
```

## Logs

`src/lib/observability/logger.ts` writes one JSON object per line. There is no logging
dependency: the surface needed (levels, child bindings, redaction, correlation) is about 150
lines, and the output is what Vercel, Datadog and Loki ingest without configuration.

- **Levels**: `LOG_LEVEL` (`debug` | `info` | `warn` | `error` | `silent`). Default `info`,
  and `warn` under test so suites stay quiet. `warn` and `error` go to stderr.
- **Correlation**: every line carries `requestId` inside a request, and `traceId`/`spanId`
  inside a span. Paste either into your log search and you get the whole story.
- **No user content.** Answers and prompts are never logged or put on a span; only ids,
  lengths, counts and durations. Keys that look secret (`apiKey`, `authorization`, `cookie`,
  `password`, `secret`, `token`, `credential`) are replaced with `[redacted]` at any depth, as a
  backstop for the day someone logs a config object.
- **Errors** are flattened to `name`, `message`, a short `stack` and the `cause` chain.
- **Inbound request IDs are validated** (`[A-Za-z0-9._-]{8,64}`): the ID is echoed into logs, so
  accepting an arbitrary header would let a client forge log lines with a newline.

Example, one failed attempt of a feedback job:

```json
{
  "component": "feedback.worker",
  "jobId": "cm…",
  "answerId": "cm…",
  "attempt": 2,
  "maxAttempts": 4,
  "error": { "name": "EvaluationError", "message": "Provider returned HTTP 503" },
  "time": "2026-12-15T03:12:30.039Z",
  "level": "error",
  "message": "Feedback job attempt failed; will retry",
  "requestId": "8d0c…",
  "traceId": "4bf9…",
  "spanId": "00f0…"
}
```

## Traces

`src/lib/observability/tracing.ts` is a thin wrapper (`withSpan`) over the OpenTelemetry API:
it starts an active span, records exceptions, sets error status and always ends the span. The
API is a **no-op until an SDK is registered**, so development and tests pay nothing and need
no collector.

`src/instrumentation.ts` registers the SDK (through `@vercel/otel`, which also enables
Next.js's own render and `fetch` spans) when `OTEL_EXPORTER_OTLP_ENDPOINT` is set. The usual
variables apply: `OTEL_EXPORTER_OTLP_HEADERS` for the vendor's API key, `OTEL_SERVICE_NAME`
(default `lattice`), `OTEL_TRACES_SAMPLER`. It is skipped on the Edge runtime.

| Span                       | Made by               | Notable attributes                                       |
| -------------------------- | --------------------- | -------------------------------------------------------- |
| `GET <route template>`     | `observeRoute`        | `http.route`, `http.response.status_code`, request id    |
| `action <name>`            | `observeAction`       | `lattice.action`, request id                             |
| `feedback.job`             | worker                | job and answer ids, attempt, `lattice.job.outcome`       |
| `feedback.evaluate`        | feedback service      | evaluator, category, latency, model calls, tokens        |
| `llm.complete`             | `LlmEvaluator`        | `gen_ai.request.model`, `gen_ai.usage.*_tokens`, attempt |
| `db SELECT` / `INSERT` / … | Prisma `query` events | `db.operation.name`, `db.query.text` (placeholders only) |

Choices worth knowing:

- **Span names use the route template**, never the URL, to keep cardinality bounded.
- **`redirect()` is not an error.** Next.js implements it by throwing, so `observeAction`
  recognises those throws (`control-flow.ts`) and leaves the span unset instead of reporting a
  failure on every successful form submit.
- **Database spans come from Prisma's `query` events, not `$extends`.** An extension would change
  the client's type and ripple through every function that takes a `PrismaClient`. The event
  arrives after the query ran, so the span is created with explicit start and end times. The
  trade-off: parentage depends on the async context at emit time, which is correct for the
  adapters used here (asserted in `database.test.ts`) but is worth re-checking after a Prisma
  upgrade. Only SQL text with placeholders is recorded, never parameter values.
- **The per-request query count** (`getRequestContext().queryCount`) falls out of the same hook.
  It is what the performance-budget work (roadmap item 19) will assert against, to catch N+1
  queries in tests instead of in production.
- **Sampling is the operator's call.** The code emits everything; set `OTEL_TRACES_SAMPLER`
  (for example `parentbased_traceidratio` with `OTEL_TRACES_SAMPLER_ARG=0.1`) when volume or
  cost matters.

## Cost accounting

Every stored `Feedback` row records what producing it cost:

| Column         | Meaning                                                                           |
| -------------- | --------------------------------------------------------------------------------- |
| `latencyMs`    | Wall time of the evaluator call, provider retries and the repair attempt included |
| `modelCalls`   | Provider calls made: 0 for the heuristic and empty answers, 2 after a repair      |
| `inputTokens`  | Summed over those calls; `NULL` if the provider did not report usage              |
| `outputTokens` | As above                                                                          |

Rows from before this change have all four `NULL`, which reads as "unknown", not "free".
Tokens are `NULL` rather than `0` when a provider omits `usage`, so an average over the column is
not silently dragged down by missing data; a total only counts what was reported.

Which evaluator is slow or expensive is then a query, not a dashboard:

```sql
SELECT evaluator,
       count(*)                       AS evaluations,
       round(avg("latencyMs"))        AS avg_ms,
       sum("inputTokens")             AS input_tokens,
       sum("outputTokens")            AS output_tokens,
       round(avg("modelCalls"), 2)    AS calls_per_evaluation   -- > 1 means repairs are common
FROM "Feedback"
WHERE "createdAt" > now() - interval '7 days'      -- SQLite: datetime('now', '-7 days')
GROUP BY evaluator;
```

A `calls_per_evaluation` creeping above 1 is the early signal that a prompt or model change
made the output harder to parse. That is cheaper to notice here than on the invoice.

## Trade-offs and what would change

- **Logs as the audit trail for money, traces for time.** Token counts live in the database
  because they are business data (cost per user, per evaluator), while per-call timing lives in
  traces, which are sampled and expire. If cost attribution per user matters, add `userId` to
  the row; it was left out to avoid a join-key on a table that is otherwise anonymous to the
  evaluator.
- **Per-process state.** Request context is `AsyncLocalStorage`, so it is per request and safe on
  serverless; there is no in-process metrics registry, deliberately. Counters and histograms
  derived from spans (or from the SQL above) survive cold starts; an in-memory counter does not.
- **Fire-and-forget export.** On Vercel the OTLP exporter flushes best-effort around the
  response; a function frozen mid-export can drop its last spans. `@vercel/otel` handles the
  common case, and the logs remain the source of truth for anything that must not be lost.
- **At larger scale:** sample by outcome (keep every error and slow trace, a fraction of the
  rest) in a collector's tail-sampling processor rather than in the app, and ship logs through the
  platform drain instead of stdout scraping.
