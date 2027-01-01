# Account data rights

Roadmap item 18. A signed-in user can **download everything Lattice stores about them** and
**delete their account**, from `/account` ("Account & data" on the dashboard). Both work for
Google accounts and demo accounts.

```
/account  ──────────────►  GET /account/export     src/lib/account/export.ts   read-only, caller's id from the session
   │
   └── typed confirmation ─►  deleteAccountAction   src/lib/account/delete.ts   one transaction, ON DELETE CASCADE
                                   │
                                   └─► clear session cookie ─► /account-deleted (public)
```

## What is stored, and what the export does with it

| Table (model)                             | Owned via               | In the export?                                                                                      |
| ----------------------------------------- | ----------------------- | --------------------------------------------------------------------------------------------------- |
| `User`                                    | itself                  | Yes: email, name, picture URL, role, created, demo expiry                                           |
| `PracticeSession`                         | `userId`                | Yes                                                                                                 |
| `Answer`                                  | session                 | Yes, with the question **as it was asked** (see below) and the last in-browser test run             |
| `Feedback`, `FeedbackScore`               | answer                  | Yes: scores per dimension, summary, evaluator, rubric and prompt version, latency and token counts  |
| `ReviewCard`                              | `userId`                | Yes                                                                                                 |
| `ShadowEvaluation`, `ShadowScore`         | answer                  | No: unvalidated scores from a candidate evaluator, never shown or acted on per user                 |
| `FeedbackBudget`                          | `userId`                | No: a rate-limit bucket (a float and a timestamp), operational state rather than the user's content |
| `FeedbackJob`                             | answer                  | No: queue state; `lastError` is operator-facing text that can quote provider errors                 |
| `Question`, `Company`, `QuestionRevision` | nobody (shared content) | Only the questions the user was asked, inline. Never deleted with the account                       |

Login sessions are encrypted JWT cookies, not rows, so there is nothing about them to export or
delete server-side (see [Authentication](authentication.md)).

### Why the export resolves question versions

An answer remembers the version of the question it was asked (`Answer.questionVersion`, from
[Question authoring](question-authoring.md)). Exporting only a slug would make the file
unreadable after an edit: "answer to _which_ prompt?" So the export runs the same
`pinQuestions` resolver the history pages use and writes the title, prompt, difficulty and
version the user actually saw.

### Shape

```json
{
  "format": "lattice-account-export",
  "formatVersion": 1,
  "exportedAt": "2026-12-24T03:00:00.000Z",
  "account": {
    "id": "…",
    "email": "…",
    "name": "…",
    "role": "USER",
    "createdAt": "…",
    "demoExpiresAt": null
  },
  "practiceSessions": [
    {
      "id": "…",
      "status": "SUBMITTED",
      "timeLimitSec": 3600,
      "startedAt": "…",
      "submittedAt": "…",
      "answers": [
        {
          "position": 0,
          "question": {
            "slug": "two-sum",
            "title": "…",
            "prompt": "…",
            "category": "CODING",
            "difficulty": "EASY",
            "version": 1
          },
          "content": "…",
          "timeSpentSec": 300,
          "submittedAt": "…",
          "runEvidence": null,
          "feedback": {
            "overallScore": 4,
            "summary": "…",
            "evaluator": "heuristic-v1",
            "rubricVersion": 1,
            "scores": [{ "dimension": "clarity", "score": 3, "comment": "…" }],
            "usage": { "latencyMs": 12, "modelCalls": 0, "inputTokens": null, "outputTokens": null }
          }
        }
      ]
    }
  ],
  "reviewCards": [
    { "question": { "slug": "two-sum", "title": "…" }, "ease": 2.5, "intervalDays": 6, "…": "…" }
  ]
}
```

`format` and `formatVersion` exist so a consumer can tell the file apart and a future shape
change is deliberate. There is no import: it is a portability and access export, not a backup.

## The export route

`GET /account/export` reads the user id **from the session, never from the URL or query**, so
there is no parameter to tamper with and no way to ask for someone else's file. It answers 401 to
a signed-out request (middleware redirects browsers first; the route re-checks, because
middleware is a UX layer). The response is `Cache-Control: private, no-store` and a
`Content-Disposition: attachment`, since the body holds email and answer text.

Sessions are read in keyset pages of 100 (oldest first) so no single query joins an unbounded
history, then assembled in memory. That is fine for one person's data (a few MB at the extreme);
the test reads 205 sessions across three pages and checks none are lost or repeated. If accounts
ever grow beyond that, the pages can be streamed to the response instead of collected.

**Not done: rate limiting the export.** It is one authenticated read of the caller's own rows, so
the abuse case is self-inflicted load. If that stops being true, the feedback token bucket
(`src/lib/feedback/token-bucket.ts`) is the pattern to reuse.

## Deletion

`deleteAccount(prisma, userId)` deletes the `User` row. That is the whole operation: every
user-owned table references `User` with `ON DELETE CASCADE`, directly (`PracticeSession`,
`FeedbackBudget`, `ReviewCard`) or through a session and its answers (`Answer`, `Feedback`,
`FeedbackScore`, `FeedbackJob`). Consequences worth being able to defend:

- **No application-level table list to keep in sync.** The same mechanism already purges expired
  demo accounts. What can go wrong is a _new_ user-owned model without a cascade, so
  `src/lib/account/account-data.test.ts` parses both schema files and fails if any model that
  points at `User` lacks `onDelete: Cascade`, or if a new one appears that this document and
  the export haven't decided about.
- **One transaction.** The row counts shown in the log and the delete are consistent with each
  other, and a crash cannot leave half an account. It uses `deleteMany`, so two concurrent
  submissions both finish: one removes the account, the other finds nothing and reports it gone.
- **Cascade is tested on both databases.** `delete.test.ts` populates a user in _every_ owned
  table, deletes them, and asserts every table is back to its starting count and a second
  user's rows are untouched. CI runs the suite on SQLite and on Postgres, whose cascade
  semantics are enforced by the migrations rather than the ORM.
- **The question bank survives.** `Answer.question` is `ON DELETE RESTRICT` the other way
  round: deleting an answer never deletes a question.
- **No grace period or soft delete.** Deletion is immediate and irreversible, which is what an
  erasure request asks for, and the UI says so before the user commits. The cost is no undo;
  the mitigation is the export link directly above the form and a typed confirmation.
- **Backups.** Rows leave the live database at once. Copies in database backups age out on the
  hosting provider's retention schedule, which this repository does not control.

### Confirmation

The user types `delete my account` (case and spacing ignored). A single fixed phrase instead of
their email, because demo accounts have an unmemorable address. It guards against a misclick,
not an attacker: anyone who can submit the form is already signed in as the user. The check
runs on the server, so it cannot be skipped by editing the page.

### Signing out afterwards: the stale-token problem

Sessions are JWTs (no session table), so deleting the row does not invalidate any cookie. Two
things close the gap:

1. The action clears the session cookie(s) on this browser (`session-cookies.ts`, which also
   covers HTTPS `__Secure-` and chunked tokens), then redirects to `/account-deleted`. That page
   is deliberately **outside** the protected `/account` prefix; otherwise middleware would send
   the freshly signed-out visitor to sign-in instead of confirming.
2. `getCurrentUser()` now checks that the user row still exists (one primary-key lookup).
   A cookie left in another browser, or a demo cookie after its account was purged, reads as
   signed out everywhere instead of reaching writes that would fail on a missing foreign key.
   The e2e test signs in twice with the same token, deletes from one browser, and checks the
   other is bounced.

The trade-off is a query on authenticated requests where there was none. It is indexed
(primary key) and middleware is unchanged, so it stays out of the Edge path. A `tokenVersion`
claim would avoid it but needs the same lookup to compare against.

### Re-signing in

The email is freed with the row. Signing in with the same Google account later creates a new,
empty user with a new id; nothing links it to the deleted one.

## Tests

| Layer      | File                                                                                   | Covers                                                                                                       |
| ---------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Unit       | `src/lib/account/paths.test.ts`, `session-cookies.test.ts`                             | Confirmation phrase rules, protected/public paths, cookie name matching                                      |
| Database   | `src/lib/account/export.test.ts`                                                       | Shape, caller-only data, pinned question versions, evidence parsing, 205-session pagination                  |
| Database   | `src/lib/account/delete.test.ts`                                                       | Cascade through every table, other users and the bank untouched, idempotent and concurrent deletes           |
| Schema     | `src/lib/account/account-data.test.ts`                                                 | Every model pointing at `User` cascades, in both schema files; new owned models must be accounted for        |
| Route      | `src/app/account/export/route.test.ts`, `actions.test.ts`                              | Headers, 401s, ignoring a forged user id, refusing a wrong phrase, cookie clearing                           |
| Component  | `src/components/account/delete-account-form.test.tsx`, `src/app/account/page.test.tsx` | Form behaviour and accessibility attributes, page content                                                    |
| End to end | `e2e/account.spec.ts`                                                                  | Real download, another user cannot read it, delete flow, stale cookie in a second browser, axe on both pages |
