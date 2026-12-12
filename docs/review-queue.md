# Spaced-repetition review queue

[← Lattice docs](README.md)

Practicing a question once and moving on is how answers fade. The dashboard's **Due for
review** section brings back the questions you are about to forget, most overdue first, and one
button starts a session from them. When to see a question again is decided by a small SM-2
variant (`src/lib/review/sm2.ts`) driven by the rubric score.

```
 submit session ─▶ feedback worker ─▶ evaluateAndStore ──┐ one transaction
                                       Feedback row ◀────┤
                                       refreshReviewCard ┘
                                          │  replay every scored answer to this question,
                                          │  oldest first, through sm2.review()
                                          ▼
                                     ReviewCard (userId, questionId, ease, intervalDays, dueAt…)
                                          │
     dashboard ◀─ getReviewSummary ◀──────┤  WHERE userId = ? AND dueAt <= now  (indexed)
     "Review N questions" ─▶ startSession({ mode: "review" }) ─▶ pickDueQuestions
```

## The scheduler

| Score          | Effect                                                                        |
| -------------- | ----------------------------------------------------------------------------- |
| 5, 4, 3 (pass) | streak +1; interval 1 day, then 6, then `previous × ease`; ease moves by SM-2 |
| 2, 1 (lapse)   | streak resets; due tomorrow; ease unchanged; lapse count +1                   |

Ease starts at 2.5, rises 0.1 for a 5, stays for a 4, falls 0.14 for a 3, and never drops below
1.3. Intervals are capped at 365 days.

## Design decisions worth discussing

- **A card is a cache; history is the truth.** Instead of nudging a card forward one step per
  feedback, the service replays every scored answer the user gave to that question. This makes
  three awkward cases correct for free: regenerating feedback replaces a score instead of
  counting twice, feedback that finishes out of order still schedules by _submission_ time, and
  changing the scoring rules is a replay rather than a data migration. The cost is one small
  indexed read per stored feedback; a user has a handful of attempts per question, not
  thousands. A forward-only update would be cheaper and wrong in exactly those cases.
- **Same transaction as the feedback.** `store()` refreshes the card inside the transaction
  that writes the `Feedback` row, so the queue can never miss feedback that exists, and a
  failed write leaves both untouched.
- **Skipped questions don't count.** An unanswered question is scored 1 by the fixed
  `empty-answer` evaluator without any model call. Treating that as a lapse would punish a
  question the user never attempted, so those rows are excluded from scheduling.
- **Textbook SM-2, adjusted for long-form answers.** The 1–5 rubric score stands in for the
  0–5 recall quality, so "pass" means 3 or more; a lapse comes back _tomorrow_ rather than
  later in the same sitting, because re-asking a written system-design answer minutes later
  tests short-term memory, not recall.
- **No background job.** "Due" is a comparison against the clock at read time, so nothing has
  to run on a schedule and a missed cron cannot make cards stale.
- **Estimated scores.** Heuristic and LLM evaluators grade on different curves (see
  [Feedback calibration](feedback-calibration.md)); the schedule inherits that noise. If a
  user's evaluator changes, the replay still treats all scores alike. A per-evaluator
  calibration offset would be the next refinement.

## Where it lives

| Piece                                 | File                                          |
| ------------------------------------- | --------------------------------------------- |
| Scheduler (pure functions)            | `src/lib/review/sm2.ts`                       |
| Card maintenance and queries          | `src/lib/review/service.ts`                   |
| Starting a session from due questions | `src/lib/practice/service.ts` (`review` mode) |
| Dashboard section                     | `src/components/review/review-queue.tsx`      |
| Model and migrations                  | `ReviewCard` in `prisma/schema.prisma`        |
