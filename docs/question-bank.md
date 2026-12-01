# Question bank

[← Lattice docs](README.md)

`/questions` lists the bank with category, difficulty and company filters; `/questions/<slug>`
shows the full prompt. Both are public: browsing should not need an account, while practice
sessions (`/practice`, `/history`) do.

```
/questions?category=coding&difficulty=hard&company=stripe&page=2
           └──────────── parseQuestionFilters() ─────────────┘
                                │  forgiving: bad values drop that one filter
                                ▼
            listQuestions()  +  getQuestionFacets()      (src/lib/questions/repository.ts)
                                │
                                ▼
            questionsHref(filters) === requested URL ? render : redirect(canonical)
```

- **URL is the state.** Filters are query parameters with public slugs (`system-design`, not
  `SYSTEM_DESIGN`), so every view is linkable and the back button works. The filter form is a
  plain GET form: no client JavaScript, no client state to keep in sync.
- **One URL per view.** A GET form submits empty selects (`?category=&company=`), and links pick up
  stray parameters. The page redirects any non-canonical query, including a page past the end,
  to the canonical URL built by `questionsHref()`, which also makes caching and analytics simpler.
- **Faceted counts.** Each filter option shows how many questions it would return. Each facet
  applies every _other_ active filter but not its own (the usual faceted-search rule), so with
  `category=coding` selected the category list still shows the system-design count. Zero-count
  options are disabled rather than hidden, so the list does not jump around.
- **Deterministic paging.** Ordered by title, then slug. Ordering by difficulty would sort
  alphabetically (`EASY, HARD, MEDIUM`) because enums are `TEXT` on SQLite. Paging is
  `OFFSET`-based, which is fine for a bank of hundreds; a large, frequently changing list would
  want keyset pagination.
- **Tested end to end.** The read model and both pages are tested against a real SQLite database
  loaded with the real seed, not mocked query results.
