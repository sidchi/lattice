# Data model

[← Lattice docs](README.md)

```
User 1──n PracticeSession 1──n Answer 1──1 Feedback 1──n FeedbackScore
                                 n
                                 │
                                 1
                  Company 1──n QuestionCompany n──1 Question
```

| Model             | Notes                                                                                      |
| ----------------- | ------------------------------------------------------------------------------------------ |
| `Question`        | Natural key `slug`; `category` (system design, behavioral, coding), `difficulty`, time box |
| `Company`         | Filter tags. Illustrative topic fits, not claims that a company asked a question           |
| `PracticeSession` | One timed mock interview. Not called `Session`: Auth.js needs that name for login sessions |
| `Answer`          | One per question per session, ordered by `position`; `RESTRICT` keeps answered questions   |
| `Feedback`        | Rubric evaluation of an answer, with one `FeedbackScore` row per rubric dimension          |

Rubric scores are rows rather than a JSON column so "weakest dimensions over time" is a
`GROUP BY`, and the schema stays portable between SQLite and Postgres. Deleting a user
cascades to their sessions, answers and feedback.

The seed (`src/lib/seed`) validates the whole question bank before writing (duplicate slugs,
unknown company tags), then upserts on slugs inside one transaction, so it is safe to re-run
after editing questions. CI applies the migrations to a fresh database, fails if
`prisma migrate diff` finds any drift from `schema.prisma`, and runs the seed.
