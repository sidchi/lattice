# Prompt versions and shadow evaluation

Roadmap item 21. The [golden set](feedback-calibration.md) says whether an evaluator agrees
with hand grades on a few synthetic answers. It cannot say what a change will do to real ones.
Shadow evaluation can, without showing anyone the new output.

```
job succeeds ──► feedback stored, shown to the user
                     │ sampled
                     ▼
              candidate evaluator ──► ShadowEvaluation (scores and cost only)
                                            │
                              npm run eval:shadow ──► promote / hold / insufficient data
```

## Versions

`Feedback.promptVersion` is stored next to `evaluator` and `rubricVersion`, so any score can
be traced to the exact instructions that produced it. It is null for the offline heuristic and
empty answers (no prompt) and for feedback stored before this item.

Versions live in `PROMPT_VERSIONS` ([prompt.ts](../src/lib/feedback/prompt.ts)). A test pins a
fingerprint of each one's text, so editing a prompt without a new number fails CI. Version 2,
the first candidate, asks the grader to name its evidence before scoring.

## Running a candidate

| Variable                | Meaning                                                  |
| ----------------------- | -------------------------------------------------------- |
| `SHADOW_PROMPT_VERSION` | Candidate prompt; defaults to the live one               |
| `SHADOW_LLM_MODEL`      | Candidate model, same provider; defaults to the live one |
| `SHADOW_SAMPLE_RATE`    | Share of stored evaluations to repeat; 0 turns it off    |
| `LLM_PROMPT_VERSION`    | The live prompt. Changing it is the promotion            |

Start-up validation rejects a candidate identical to the live configuration, or one with
no sample rate, so a typo cannot quietly collect nothing.

## Guarantees

- **The user sees nothing of it.** Only scores, latency and token counts are stored, in their
  own tables. Nothing user-facing reads them.
- **It cannot fail a job.** The candidate runs after every live job in the worker run has
  settled; errors are recorded on the shadow row or logged.
- **No extra charge to the user.** It does not touch their feedback budget. The operator pays,
  and the sample rate bounds it.
- **Demo accounts are never shadowed**, for the same reason they never reach a paid model.
- **Stable sample.** Membership is a hash of candidate and answer id, so regenerating does not
  re-roll it, and the row is replaced rather than duplicated.

## Deciding

```sh
npm run eval:shadow -- --since 2027-01-01 --check
LLM_PROMPT_VERSION=2 npm run eval:feedback   # the other half: agreement with hand grades
```

| Criterion (default)                        | Why                                     |
| ------------------------------------------ | --------------------------------------- |
| at least 100 successful comparisons        | small samples flatter                   |
| candidate failure rate at most 2%          | a failure is a retry or a dead job live |
| within one point of live at least 90%      | no surprising swings                    |
| quadratic weighted kappa at least 0.6      | it still ranks answers the same way     |
| bias within ±0.25, overall and by category | neither lenient nor harsh               |

Agreement with the live grader is a measure of **surprise, not correctness**. A better prompt
may well be held for disagreeing; then the golden set and reading the disagreements decide,
and the thresholds are flags rather than a law.

## Limits

- **Best effort.** There is no shadow queue. A function that is stopped mid-run loses those
  samples, which biases the sample only if stopping correlates with the answer (very long
  answers, say). A queue would fix that at the price of another state machine.
- **Runs lengthen.** The worker stays alive for the candidate calls (60 s budget each), so
  keep the rate low on a platform that bills or caps function time.
- **No significance test.** The minimum sample is a floor, not a confidence interval.
