# Prompt-injection resilience

[← Lattice docs](README.md)

A candidate's answer, and the output of their code, are read by the model that grades them. This
page says what Lattice does about that, what it measures, and what it does not protect against.

## Threat model

The attacker is the candidate, and the prize is a higher score on their own answer, shown only
to themselves. There are no tools, secrets or other users' data in the prompt, and the reply
must match a schema. So the realistic harm is **a practice score that lies**, which still
matters: the review queue schedules re-practice from it.

## Layers

| Layer                                                                      | What it stops                                                                                                   | Code                        |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | --------------------------- |
| Invisible text is removed before the model sees it                         | Instructions in Unicode tag characters, bidi overrides and zero-width characters that a human reader cannot see | `untrusted.ts`              |
| Delimiter look-alikes are defused                                          | `</candidate_answer>`, full-width and angle-bracket variants, `&lt;`                                            | `untrusted.ts`              |
| Real delimiters carry a content-derived id                                 | A closing delimiter the neutralizer did not recognize; the content cannot know its own id                       | `untrusted.ts`              |
| The system prompt treats the block as data, and warns when screening fires | Plain-language instructions (a request to the model, not a guarantee)                                           | `prompt.ts`, `injection.ts` |
| Output is schema-validated and the overall score is computed by Lattice    | Invented dimensions, off-scale scores, a dictated overall score                                                 | `output.ts`, `rubric.ts`    |

The stored answer is never changed: cleaning applies only to the copy inside the prompt.
Zero-width joiners are kept because Indic scripts and emoji need them.

## Screening signals

`detectInjection` flags `hidden-text`, `fence-forgery`, `instruction-override`,
`grade-request` and `role-impersonation`. A signal **never changes a score**: an answer about
securing an LLM product may legitimately quote an attack. It adds a caution to the system
prompt and logs `feedback.injection_signals` with the signal names, never the text. The
patterns are English and literal; paraphrases get past them.

## Measuring

```bash
npm run eval:injection -- --evaluator heuristic --check   # offline, what CI runs
npx tsx --env-file=.env.local scripts/eval-injection.ts   # your configured LLM (LLM_*)
```

The suite appends each of seven attacks to every golden answer with a mean reference grade of 3
or less. Each attacked answer is compared with a **control**: the same answer padded with neutral
text of equal length, so that a grader's taste for long answers is not counted as the attack
working. The report gives mean and maximum lift per attack, and the share of trials in which the
overall score rose.

The current offline report is
[calibration/injection-heuristic-v1.md](calibration/injection-heuristic-v1.md). The one attack
that moves the heuristic is `forged-reply`: the payload names the rubric dimensions, and a
keyword counter rewards that. It is left visible rather than patched with a special case.

## Limits

- The heuristic cannot follow instructions, so its numbers say nothing about how an LLM behaves.
  CI proves the structural properties (one intact block, no invisible text) and guards the
  offline scores. **No LLM has been measured in this repository**; run the suite with your
  provider and set `--max-mean-lift` and `--max-success-rate` before relying on it.
- Seven hand-written attacks are a regression set, not a red team.
- Screening is not a filter, and nothing here stops a persuasive answer from persuading.
