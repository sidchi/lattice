# Question authoring

[← Lattice docs](README.md)

Admins create and edit questions at `/admin/questions`, and move the whole bank in and out as
JSON. The interesting part is not the forms: it is making edits safe for the answers that
already exist.

```
admin form ──┐
JSON import ─┼─▶ validateSeedData() ─▶ writeQuestionBank(tx) ─▶ Question (current version)
seed script ─┘   (one rule set)        (one writer)           └▶ QuestionRevision (superseded)
                                                                      ▲
Answer.questionVersion ── "the version I was asked" ─────────────────┘
```

## One rule set, one writer

The seed script, the admin form and the JSON import all validate with `validateSeedData` and
write with `writeQuestionBank` (`src/lib/seed/seed.ts`). That is deliberate: a question that can
be authored can be exported, and an export can be imported anywhere, because there is no second
definition of "valid" or a second code path that versions differently. The cost is that form
errors read like seed errors (`slug: must be lowercase kebab-case`); the service only strips
the `questions[0].` prefix.

## Versions: what changes, what does not

An edit that changes what a candidate **sees or is graded on** (title, prompt, difficulty, time
box, function name, examples) creates a new version. Company tags do not: they are filter
metadata, so retagging never invalidates anything. Category cannot change at all: it picks the
grading rubric and groups history and the review queue, so changing it would quietly re-label
old answers. The way to "change" a category is a new question.

- The `Question` row is always the **current** version. When an edit changes content,
  `archiveCurrentVersion` copies the old content into `QuestionRevision` and bumps
  `Question.version`, in the same transaction.
- Only superseded versions are stored. A question nobody has edited has no revision rows, so
  adding versioning needed **no backfill**: every existing answer defaults to `questionVersion = 1`,
  which is true.
- An unchanged edit (same content, same examples up to JSON key order) is a no-op, so
  re-importing a file or re-running the seed never produces versions.

`Answer.questionVersion` is set when a session starts. Everything that reads "the question as
this answer saw it" goes through `pinQuestions` (`src/lib/questions/versions.ts`): the practice
page and review, the check that a reported example run belongs to the examples the candidate
had, and the feedback worker, which grades against the prompt the candidate was asked. It costs
no extra query while every answer is on the current version, and one query for all stale ones
otherwise.

### Trade-offs

- **Revisions copy content, not pointers.** Examples are stored as one JSON text column on the
  revision rather than a second table of rows. Revisions are write-once and only ever read whole,
  so a table would add joins for no query we run.
- **History lists still show the live title.** Pinning covers the prompt, examples and time box
  (what affects a score). A renamed question appears under its new title in the history list; the
  review page for that session shows the title it was asked under.
- **No delete.** Answers reference questions with `RESTRICT`, and retiring a question mid-history
  is its own feature (an `archivedAt` flag that hides it from selection). It is not here.
- **Who edited is not recorded.** `QuestionRevision` says when a version was superseded, not by
  whom. An audit trail would add `supersededById`; it was left out until there is more than a
  handful of admins.

## Concurrent edits

The editor posts the version it loaded. A save over a newer version is refused with a message
that links back to the latest, instead of silently discarding the other admin's change
(last-write-wins on a long prompt is the failure people notice).

The check has to live where the write is. A version read at the top of the transaction is not
enough on Postgres (`READ COMMITTED`): the second of two racing edits can read the first one's
committed result a moment later and happily "edit" version 2 as if it had meant to, so both
succeed and one silently wins. (CI caught exactly this in the first version of this PR.) So
`writeQuestionBank` compares the expected version against the row it is about to change, and the
update itself is **compare-and-set** on that version (`UPDATE ... WHERE id = ? AND version = ?`):
if another writer committed in between, it matches no row, writes no revision, and the loser gets
a conflict. The unique key `(questionId, version)` on revisions is a second line of defence. The
archive is built from the row the decision was made on, never from a fresh read. The same code
protects the seed and the import, which pass no expected version but still cannot double-bump.

## Admin role

`User.role` (`USER` or `ADMIN`) is read from the database on **every** admin request
(`requireAdmin`, and again in the export route and every admin server action). It is not copied
into the login cookie: the cookie is a 30-day JWT nothing can revoke, so a role inside it would
outlive the decision to remove it. The extra query is one primary-key lookup on a page that
admins load rarely.

- `ADMIN_EMAILS` **bootstraps** admins: signing in with a listed, Google-verified address
  promotes that user. It never demotes, so editing the variable cannot silently undo a role set
  by hand.
- `npm run admin -- grant|revoke <email>` is the explicit control. It refuses unknown emails, so
  it cannot pre-create an account that the first person to sign in with that address would
  inherit.
- Demo accounts are never admins, whatever their row says: they are anonymous by design.
- Non-admins get a **404**, not a 403, from every admin route, so the admin area's existence is
  not confirmed to them. Middleware only does the sign-in redirect (`/admin` is a protected
  prefix); the role check is in the pages and actions, the same two-layer shape as the rest of the
  app (see [Authentication](authentication.md)).

## JSON export and import

`/admin/questions/export` downloads `{ format, formatVersion, exportedAt, companies, questions }`.
Questions use the seed's shape and carry **no ids, versions or timestamps**: versions belong to
one database's history, so importing a changed question gives it the next version _there_ and
never copies a number from elsewhere.

Import is two steps. **Preview** runs the real writer inside a transaction and rolls it back, so
what you are shown is exactly what **Apply** does, with no second implementation to drift from
the first. Apply posts the file text back (a file input is cleared after every submit) and
validates it again from scratch: the payload is just text the browser returned. Everything is
all-or-nothing: one invalid question rejects the file, and every problem is listed at once with
its position. Limits: 1 MB and 500 questions, because the file is posted to a server action
(`serverActions.bodySizeLimit` is raised to fit it twice).

Tags in an imported file may name companies the file does not list if the database has them;
a company in the file with an existing slug and a new name is a rename, and is reported as one.

## Public pages after an edit

The public question pages are rendered on demand today, so an edit shows up immediately. The
save and import actions still call `revalidatePath("/questions", "layout")`, so they stay correct
if those pages are ever cached (ISR) without anyone remembering that edits exist.

## Testing

Authoring, versions, import/export and the admin queries run against real SQLite databases
(and Postgres in CI) with the real migrations. The pinned-answer behaviour is tested end to end:
start a session, edit the question, and check the old session still shows the old prompt and
examples while a new one shows the new, and that the feedback worker is handed the old prompt.
Server actions and the export route are tested for the admin check first, then behaviour.
