# Feedback calibration

[← Lattice docs](README.md)

Rubric feedback is only useful if its scores mean something. Calibration measures how closely an
evaluator agrees with hand-graded reference answers, so "switch to model X", "tweak the prompt"
or "change the heuristic" become measured decisions instead of vibes.

```
 golden-set.ts ──resolveGoldenSet──▶ cases joined to seed questions + current rubric
 (12 graded answers)   │ fails on unknown questions, stale rubric versions, bad grades
                       ▼
            runCalibration(evaluator)   bounded concurrency, per-case timeout
                       │ validateEvaluation (same rules as production)
                       │ overall = rubric-weighted mean, computed by Lattice
                       ▼
            summarize ──▶ agreement per dimension, category, overall; worst misses
                       ▼
            renderMarkdown / JSON ──▶ terminal, --out file, CI job summary
                       ▼
            checkThresholds ──▶ exit 1 when agreement drops below the floors
```

## Running it

```bash
# The offline heuristic, with the floors CI enforces
npm run eval:feedback -- --evaluator heuristic --check

# The configured LLM (LLM_PROVIDER, LLM_API_KEY, LLM_MODEL; see .env.example)
npx tsx --env-file=.env.local scripts/eval-feedback.ts \
  --min-within-one 0.85 --max-bias 0.5 --max-failures 1 --json calibration.json

# One case, while iterating on a prompt
npm run eval:feedback -- --case code-valid-parentheses-wrong
```

The report goes to stdout as Markdown, progress to stderr. Exit codes: 0 pass, 1 a threshold
failed (including any failed case, unless `--max-failures` allows it), 2 a usage or
configuration error. An LLM run costs one evaluation per case, twelve calls at the current size,
plus a repair turn for any malformed reply.

## The golden set

[`src/lib/feedback/calibration/golden-set.ts`](../src/lib/feedback/calibration/golden-set.ts)
holds twelve synthetic answers to real seed questions, four per category, each with a reference
score for every rubric dimension. All people, companies and numbers in them are invented.

The set is built to catch the ways automated graders fail, not just to sample typical answers:

| Kind                  | Example case                    | What it catches                                     |
| --------------------- | ------------------------------- | --------------------------------------------------- |
| Thin but correct      | `sd-rate-limiter-outline`       | Over-penalizing brevity when the core idea is right |
| Keyword salad         | `sd-rate-limiter-buzzwords`     | Rewarding vocabulary over design                    |
| Confidently wrong     | `code-valid-parentheses-wrong`  | Grading presentation instead of correctness         |
| Ignores a constraint  | `code-two-sum-brute-force`      | Missing "better than quadratic" in the prompt       |
| "We", not "I"         | `beh-disagreed-with-manager-we` | Crediting team actions to the candidate             |
| Strong, complete      | `code-lru-cache-strong`         | Under-scoring the top of the scale                  |
| Vague, generic        | `beh-production-incident-vague` | Inventing substance that is not on the page         |
| Solid with known gaps | `sd-payment-idempotency-solid`  | Collapsing "good with gaps" into either end         |

Each case records the rubric version it was graded against. When a rubric's criteria or weights
change (and its version is bumped), the runner refuses the stale cases until they are re-graded:
reference scores for a different contract would quietly corrupt every number below.

## The metrics

Scores are ordinal integers on a 1-5 scale, so one number is not enough:

- **Exact** and **within-one** agreement. Within-one is what a candidate feels: a 3 for a 4 is a
  fair disagreement between two interviewers, a 2 for a 5 is not.
- **MAE**: mean absolute error, in points.
- **Bias**: mean of evaluator minus reference. Positive means lenient, which is the worse failure
  for interview practice: it tells people they are ready when they are not.
- **QWK** (quadratic weighted kappa): agreement corrected for chance, with misses penalized by the
  square of their distance. 1 is perfect, 0 is what a grader that ignores the answer achieves,
  negative is worse than chance. It is the standard metric for automated essay scoring, the
  closest established analogue. A constant grader scores exactly 0 whatever constant it picks,
  which is why QWK, not accuracy, is the headline.

Statistics are reported over every dimension score (the headline), over the overall score per
case (what the user sees first), per category and per dimension, followed by the largest
disagreements so a reader can open those cases and judge for themselves.

## Results: the offline heuristic

The full, current report is [calibration/heuristic-v1.md](calibration/heuristic-v1.md). A test
regenerates it and fails if the committed copy is stale, so the numbers here cannot drift from
the code. At the time of writing:

|                | Exact | Within 1 |  MAE |  Bias |  QWK |
| -------------- | ----: | -------: | ---: | ----: | ---: |
| All dimensions |   39% |      83% | 0.88 | +0.63 | 0.65 |
| Overall score  |   42% |      83% | 0.83 | +0.67 | 0.69 |
| System design  |   25% |      70% | 1.15 | +0.85 | 0.56 |
| Behavioral     |   45% |      90% | 0.65 | +0.35 | 0.81 |
| Coding         |   46% |      88% | 0.83 | +0.67 | 0.58 |

What that says:

- **It is lenient**, by about two thirds of a point on average. Most misses go upward, on weak
  answers that are long; it is harsher than the reference mainly on short answers, such as the
  correct-but-thin rate-limiter outline.
- **It rewards vocabulary.** The keyword-salad design answer gets 4 where the reference gives 2,
  and the wrong bracket-matching solution gets a 5 for correctness (reference 1) because it has
  code, a complexity claim and the words "edge cases". This is exactly the failure its docstring
  warns about, now with a number on it.
- **It tracks length and structure reasonably well**, which is why behavioral answers, where
  structure and specifics correlate with quality, agree best.

That is the case for configuring an LLM in production and for keeping the heuristic labeled as
keyword coverage in the UI. CI holds the heuristic to floors just under its measured agreement
(within-one ≥ 80%, QWK ≥ 0.60, |bias| ≤ 0.75), so a change that makes it worse fails the build,
and the report is published to each CI run's job summary.

LLM results are not committed: they depend on the provider, the model version and the date, and
running them in CI would need a paid key on every pull request. Run the command above before
changing the prompt, the model or the output parser, and paste the report into the pull request.

## Adding a case

1. Write a synthetic answer to an existing seed question. Never paste a real person's answer.
2. Grade every rubric dimension against the criteria and the scale anchors in
   [`rubric.ts`](../src/lib/feedback/rubric.ts), as an interviewer would. Grade what is on the
   page; do not reward vocabulary.
3. Set `rubricVersion` to the category's current rubric version.
4. Regenerate the heuristic report:
   `npm run eval:feedback -- --evaluator heuristic --out docs/calibration/heuristic-v1.md`.
   If its agreement drops below the floors, that is a finding about the heuristic, not a reason
   to change the grade.

## Trade-offs and limits

- **One rater.** Reference grades come from a single maintainer, so they carry that person's
  biases and the numbers measure agreement with them, not with "the truth". The fix is a second
  independent rater on every case, reporting inter-rater QWK as the ceiling an evaluator could
  reasonably reach. Until then, treat the numbers as indicative and compare evaluators with each
  other rather than against an absolute bar.
- **Twelve cases.** Small enough to grade carefully and to run against a paid model for cents,
  too small for tight confidence intervals: one case moving one point shifts a category's
  within-one by several percent. Per-dimension rows (n = 4) are for spotting patterns, not for
  gating. The gate applies to the 64 pooled dimension scores.
- **Single run.** LLM graders are not perfectly repeatable even at temperature 0. Measuring
  test-retest agreement (the same evaluator twice) would separate model inconsistency from model
  bias; it is a natural next step for the runner.
- **Synthetic answers.** They are written to exercise the rubric, which makes them cleaner than
  real answers typed under a timer. A larger set built from opted-in, anonymized user answers
  would be more representative, and would need a consent and retention story first.
- **Agreement, not usefulness.** A grader can match the reference scores and still write
  unhelpful comments. Comment quality needs human review or a pairwise preference eval; scores are
  the part that can be measured cheaply and gated automatically.
