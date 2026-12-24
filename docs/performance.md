# Performance budgets

[← Lattice docs](README.md)

Three budgets, each guarding a different way a page gets slow, each failing CI when crossed:

| Budget                                       | Guards against                                           | Where it lives      | Runs                      |
| -------------------------------------------- | -------------------------------------------------------- | ------------------- | ------------------------- |
| **Bundle size** (gzipped JS and CSS / route) | A dependency or client component that bloats every visit | `perf/budgets.json` | `npm run perf:bundle`     |
| **Query count** (queries / page render)      | An N+1, or a read that quietly doubles                   | `perf/budgets.json` | `npm test` (Vitest)       |
| **Lighthouse** (scores and Core Web Vitals)  | What the other two cannot see: render-blocking, layout   | `lighthouserc.cjs`  | `npm run perf:lighthouse` |

```
 npm run build ──▶ .next/app-build-manifest.json ──▶ perf:bundle      gzip each chunk a cold visit loads
 npm test      ──▶ throwaway DB, 2 vs 45 sessions ─▶ query-budgets    same page, small and large data
 npm run build ──▶ next start + signed-in fixture ─▶ perf:lighthouse  6 pages x 3 runs, medians asserted
```

A budget is a number a reviewer can disagree with in a PR. Raising one is a one-line diff in
`perf/budgets.json` that has to be justified next to the change that needs it; silently
getting slower is not an option.

## Results

Measured on a development sandbox at the commit that introduced the budgets. CI runners are
slower and noisier, so the thresholds sit above these numbers, not on them.

### Bundle (gzip, first load)

The root layout's chunks (React, the Next.js runtime, `main-app`: about 103 kB) plus the
route's own. The route-specific part is tiny almost everywhere because pages are server
components; the heavier routes are the ones with a client editor or the sign-in and dashboard
forms.

| Route                                      | JS       | Budget | CSS    |
| ------------------------------------------ | -------- | ------ | ------ |
| `/`, `/questions`, `/history`, `/practice` | 106.5 kB | 115 kB | 5.0 kB |
| `/practice/[id]` (answer editor)           | 112.2 kB | 115 kB | 5.0 kB |
| `/dashboard`, `/signin`                    | 116.0 kB | 120 kB | 5.0 kB |

These agree with the "First Load JS" column of `next build`. The CSS budget is 7 kB.

### Queries per render

| Page                                | Queries | Budget |
| ----------------------------------- | ------: | -----: |
| `/history`                          |      14 |     14 |
| `/history?scoredBy=…`               |      22 |     22 |
| `/questions` (any filter, any page) |       7 |      7 |

The same counts at 2 and at 45 sessions: nothing scales with the data. The budget equals the
measurement on purpose. A new query on a hot page should be a decision, so adding one makes the
test fail and the author either removes it or raises the budget with a reason.

### Lighthouse (median of three, mobile profile)

| Page                                | Perf | A11y | Best practices | FCP / LCP |    TBT | CLS |
| ----------------------------------- | ---: | ---: | -------------: | --------: | -----: | --: |
| `/`                                 | 0.99 | 1.00 |           1.00 |    781 ms | 129 ms |   0 |
| `/questions`                        | 0.99 | 1.00 |           1.00 |    775 ms | 121 ms |   0 |
| `/questions/design-rate-limiter`    | 0.99 | 1.00 |           1.00 |    776 ms | 120 ms |   0 |
| `/signin`                           | 0.98 | 1.00 |           1.00 |   1084 ms | 155 ms |   0 |
| `/dashboard` (signed in)            | 0.98 | 1.00 |           1.00 |    646 ms | 153 ms |   0 |
| `/history` (signed in, 30 sessions) | 0.99 | 1.00 |           1.00 |    962 ms | 125 ms |   0 |

The report for every run is uploaded as the `lighthouse-reports` artifact of the CI job.

## Bundle budget

`npm run perf:bundle` reads `.next/app-build-manifest.json`, which lists the files each App
Router entry loads, and for every page adds the root layout's files to the page's own (each
file once). Each file is gzipped at level 9 and the sizes are summed, separately for `.js` and
`.css`.

- **Polyfills are excluded.** Next ships them as `nomodule`, which every browser that runs
  this app skips.
- **Gzip, not brotli.** A CDN usually serves brotli, which is smaller, so the number is a
  conservative upper bound rather than a prediction.
- **A route is a page.** Route handlers and layouts have no first-load cost of their own.
- **One default, a few overrides.** A default makes a new route cheap by default; an override
  in `perf/budgets.json` is a visible exception. An override naming a route that no longer
  exists fails the check, so exceptions cannot outlive the thing they excused.

In CI the table is also written to the job summary.

## Query budgets

`src/lib/perf/query-budgets.test.ts` runs the real loaders for `/history` and `/questions`
(`loadHistoryPage`, `loadQuestionBankPage`, the same functions the pages call) against a
throwaway database and counts statements with `countQueries` (`src/test/query-count.ts`). That
helper reads the same per-request counter the production request log reports
([Observability](observability.md)), so the number in a test is the number a real request
logs.

Each test makes two assertions:

1. **Constant in the data.** The count for a user with 2 sessions must equal the count for a
   user with 45, on the first page and a later one, filtered and unfiltered. This is the N+1
   detector, and it is the one that matters: a list page with a query per row is fast on the
   developer's three rows and slow in production.
2. **Under the budget.** The count must not exceed `perf/budgets.json`.

The numbers include Prisma's relation loading: a nested `select` is several statements, not
one, on both databases.

Writing the test found one real inefficiency. Every aggregate read on the history page started
with the lazy-expiry sweep ([Practice sessions](practice-sessions.md)), so a filtered view
paid for it three times. `loadHistoryPage` now sweeps once and the reads skip it
(`finalizeExpired: false`), taking the default view from 15 queries to 14 and the filtered view
from 24 to 22.

## Lighthouse

`npm run perf:lighthouse` (after `npm run build`) builds a throwaway SQLite database with the
real question bank and one signed-in user with 30 scored sessions, mints that user's session
cookie, and runs `lhci autorun`, which starts `next start` on port 3200 and loads six pages
three times each.

- **A populated, signed-in fixture.** `/history` and `/dashboard` are measured with data and a
  real session cookie sent as a header. Measured empty, or redirected to `/signin`, they would
  pass for the wrong reason.
- **Mobile profile.** Lighthouse's default: simulated slow 4G and a 4x CPU slowdown. It is the
  harder profile, and the one that approximates a phone.
- **Medians.** Three runs per page and the median asserted, so one noisy run does not fail a
  build, and a real regression, which moves all three, still does.
- **Asserted:** performance ≥ 0.9, accessibility ≥ 0.95, best practices ≥ 0.9, FCP ≤ 1.8 s,
  LCP ≤ 2.5 s, TBT ≤ 250 ms, CLS ≤ 0.1. SEO is not asserted: it is not a performance budget, and the page-level audits there (meta description, crawlability) belong with the metadata, not here.

The scores are far above their thresholds; the thresholds are set where a regression hurts,
with enough room that runner noise does not.

## Trade-offs worth discussing

- **Lab data, not field data.** Lighthouse measures one machine on a simulated network. It
  catches regressions reliably and says little about real users. Real-user monitoring (the Web
  Vitals reported by `next/web-vitals` into the same OpenTelemetry pipeline) is what would show
  p75 LCP for actual visitors; it needs a collector this project does not run.
- **Budgets as ratchets.** The query and bundle budgets equal today's numbers, so they only
  loosen by decision. The cost is a bump now and then when a feature legitimately adds a
  query; the alternative, headroom, is how budgets stop meaning anything.
- **Counting queries instead of timing them.** A count is deterministic on any machine, a
  timing is not, and the count is what an N+1 changes. It will not notice a single slow query;
  the slow-query warning in [Observability](observability.md) covers that in production.
- **Public pages only in the first-load table.** A signed-in route's JavaScript is the same
  chunks as anyone's; the budget applies to all of them, and Lighthouse covers the two
  signed-in pages with the most data.
- **Throwaway fixtures instead of a staging site.** Measuring a deployed preview would include
  the real network, the CDN and a real Postgres, and would also make CI depend on a deploy.
  The fixture keeps the job hermetic at the price of not measuring production's database
  latency.

## Running it

```bash
npm run build
npm run perf:bundle        # table, exit 1 over budget
npm run perf:lighthouse    # needs Chrome; set CHROME_PATH if it is not found
npm test -- src/lib/perf   # query budgets
```

`npm run perf` runs the bundle check and Lighthouse together. Raise a budget by editing
`perf/budgets.json` (or `lighthouserc.cjs`) in the PR that needs it, and say why in the
description.
