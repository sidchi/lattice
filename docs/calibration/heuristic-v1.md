## Feedback calibration: `heuristic-v1`

12 golden cases, 0 failed. Reference grades: One maintainer, against rubric v1. Single-rater references: treat agreement as indicative.

Bias is evaluator minus reference: positive means lenient. QWK is quadratic weighted kappa (1 = perfect, 0 = chance).

|  | n | Exact | Within 1 | MAE | Bias | QWK |
| --- | --: | --: | --: | --: | --: | --: |
| **All dimensions** | 64 | 39% | 83% | 0.88 | +0.63 | 0.65 |
| **Overall score** | 12 | 42% | 83% | 0.83 | +0.67 | 0.69 |
| System design | 20 | 25% | 70% | 1.15 | +0.85 | 0.56 |
| Behavioral | 20 | 45% | 90% | 0.65 | +0.35 | 0.81 |
| Coding | 24 | 46% | 88% | 0.83 | +0.67 | 0.58 |

### By dimension

|  | n | Exact | Within 1 | MAE | Bias | QWK |
| --- | --: | --: | --: | --: | --: | --: |
| Requirements | 4 | 50% | 75% | 0.75 | +0.75 | 0.75 |
| Architecture | 4 | 25% | 75% | 1.25 | +1.25 | 0.42 |
| Scalability & reliability | 4 | 0% | 50% | 1.50 | +1.00 | 0.43 |
| Trade-offs | 4 | 25% | 75% | 1.25 | +0.75 | 0.52 |
| Communication | 12 | 33% | 92% | 0.75 | +0.42 | 0.75 |
| Situation & stakes | 4 | 0% | 75% | 1.25 | +0.25 | 0.50 |
| Actions | 4 | 75% | 75% | 0.50 | +0.50 | 0.80 |
| Impact | 4 | 75% | 100% | 0.25 | +0.25 | 0.95 |
| Reflection | 4 | 50% | 100% | 0.50 | +0.50 | 0.88 |
| Approach | 4 | 25% | 75% | 1.25 | +0.75 | 0.48 |
| Correctness | 4 | 50% | 75% | 1.25 | +1.25 | 0.23 |
| Complexity | 4 | 50% | 100% | 0.50 | ±0.00 | 0.90 |
| Edge cases & testing | 4 | 50% | 75% | 1.00 | +1.00 | 0.62 |
| Code quality | 4 | 50% | 100% | 0.50 | +0.50 | 0.67 |

### Cases

| Case | Overall (ref → evaluator) | Note |
| --- | --- | --- |
| `sd-rate-limiter-outline` | 2 → 1 | Correct core idea, far too thin for a design round |
| `sd-rate-limiter-buzzwords` | 2 → 4 | Long and keyword-dense, but never designs a rate limiter |
| `sd-payment-idempotency-solid` | 4 → 5 | Sound design with the key ideas; light on numbers and on the processor race |
| `sd-url-shortener-strong` | 5 → 5 | Sized, concrete and explicit about trade-offs |
| `beh-production-incident-vague` | 1 → 1 | Generic, no specifics, no ownership |
| `beh-disagreed-with-manager-we` | 2 → 3 | A real situation told as 'we', with no clear outcome |
| `beh-biggest-mistake-solid` | 4 → 5 | Clear ownership and a real lesson; impact only partly quantified |
| `beh-influence-without-authority-strong` | 5 → 5 | Specific, first person, measured outcome, honest reflection |
| `code-two-sum-brute-force` | 2 → 2 | Correct output but ignores the 'better than quadratic' constraint |
| `code-valid-parentheses-wrong` | 2 → 5 | Confident and well presented, but the algorithm is wrong |
| `code-merge-intervals-solid` | 4 → 5 | Correct, clearly explained, standard solution |
| `code-lru-cache-strong` | 5 → 5 | Complete O(1) design with concurrency discussion and tests |

### Largest disagreements

- `code-valid-parentheses-wrong` correctness: reference 1, evaluator 5
- `sd-rate-limiter-buzzwords` architecture: reference 1, evaluator 4
- `sd-rate-limiter-buzzwords` tradeoffs: reference 1, evaluator 4
- `code-valid-parentheses-wrong` overall: reference 2, evaluator 5
- `code-valid-parentheses-wrong` approach: reference 2, evaluator 5
