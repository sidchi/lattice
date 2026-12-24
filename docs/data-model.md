# Data model

[← Lattice docs](README.md)

```
User 1──n PracticeSession 1──n Answer 1──1 Feedback 1──n FeedbackScore
 1                               n  1
 │                               │  └──0..1 FeedbackJob
0..1                             1
FeedbackBudget    Company 1──n QuestionCompany n──1 Question
```

| Model              | Notes                                                                                                                                                                          |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Question`         | Natural key `slug`; `category` (system design, behavioral, coding), `difficulty`, time box, content `version`                                                                  |
| `Company`          | Filter tags. Illustrative topic fits, not claims that a company asked a question                                                                                               |
| `PracticeSession`  | One timed mock interview. Not called `Session`: Auth.js needs that name for login sessions                                                                                     |
| `Answer`           | One per question per session, ordered by `position`; `RESTRICT` keeps answered questions; `questionVersion` pins the version asked; `runEvidence` holds the latest example run |
| `Feedback`         | Rubric evaluation of an answer, one `FeedbackScore` row per dimension, plus its cost (latency, calls, tokens)                                                                  |
| `FeedbackBudget`   | Per-user token bucket metering evaluations; `version` makes updates compare-and-set                                                                                            |
| `ReviewCard`       | Spaced-repetition state per user and question; a cache rebuilt by replaying scored answers                                                                                     |
| `CodingExample`    | One example test of a runnable coding question (`args` and `expected` as JSON text); see [Coding runner](coding-runner.md)                                                     |
| `QuestionRevision` | A superseded version of a question; the `Question` row is the current one. See [Question authoring](question-authoring.md)                                                     |
| `FeedbackJob`      | The queued work that produces an answer's feedback: status, attempts, backoff, claim, error                                                                                    |

Rubric scores are rows rather than a JSON column so "weakest dimensions over time" is a
`GROUP BY`, and the schema stays portable between SQLite and Postgres. Deleting a user
cascades to their sessions, answers and feedback, and to their feedback budget, jobs and
review cards. That cascade is the account deletion mechanism, and a test fails if a model
that points at `User` lacks it ([Account data rights](account-data.md)).

`User.role` is `USER` or `ADMIN` (see [Question authoring](question-authoring.md#admin-role)).

The seed (`src/lib/seed`) validates the whole question bank before writing (duplicate slugs,
unknown company tags), then upserts on slugs inside one transaction, so it is safe to re-run
after editing questions. CI applies the migrations to a fresh database, fails if
`prisma migrate diff` finds any drift from `schema.prisma`, and runs the seed.
