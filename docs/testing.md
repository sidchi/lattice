# End-to-end tests and accessibility

[← Lattice docs](README.md)

`npm run e2e` drives the production build in Chromium: sign-in, the full practice flow and the
results it produces, plus an automated accessibility audit of every page.

```bash
npx playwright install chromium   # once
npm run build                     # E2E runs against `next start`, not the dev server
npm run e2e                       # fresh e2e/.state/e2e.db, app on :3100, then the suite
```

```
 playwright.config.ts ── webServer: e2e/prepare.ts ──▶ fresh SQLite: migrations + real seed + personas
        │                           └──▶ next start :3100 (sign-in on, offline feedback evaluator)
        ▼
 auth.spec.ts           redirects with return paths · OAuth start (stopped at Google's door)
                        · forged cookie rejected · open-redirect guard · sign out
 practice.spec.ts       question → answer → save → reload → submit → feedback → history/dashboard
                        · another user gets 404 · multi-question autosave · empty states
 admin.spec.ts          non-admins get 404 · create and edit a question · an earlier session keeps its
                        wording · JSON export and import preview · axe on the admin pages
 account.spec.ts       export is the caller's own data · wrong phrase deletes nothing · delete signs out,
                        a leftover cookie elsewhere is bounced · axe on the account pages
 accessibility.spec.ts  axe (WCAG 2.1 A/AA + 2.2 AA) on every page, light and dark
                        · skip link · visible focus · keyboard-only practice session
```

- **Real app, real database, no mocks inside the server.** The suite runs the production build
  against a fresh SQLite database with the committed migrations and the real question bank.
  Feedback uses the offline heuristic evaluator, so results are deterministic and need no keys.
- **Signing in without Google.** A test can't complete a real Google login, so the flow is split
  at the one step that needs Google. `auth.spec.ts` clicks "Continue with Google" and checks the
  authorization request NextAuth builds (client id, redirect URI, `prompt=select_account`,
  state/PKCE, the preserved return path), intercepting it before it leaves the browser. Signed-in
  tests start from the cookie a completed sign-in would set: users are provisioned through the
  same `UserStore` the OAuth callback uses, and the cookie is encrypted with NextAuth's own
  `encode()`, so middleware, `getServerSession`, `requireUser` and ownership checks all run for
  real. The app has no test-only login route or auth bypass.
- **Isolation by persona.** Each spec signs in as its own user (`e2e/support/personas.ts`), so
  specs run in parallel on one database. Assertions about counts are relative to the state at
  the start of the test, so CI retries stay meaningful.
- **Offline caveat.** NextAuth fetches Google's OpenID discovery document when sign-in starts,
  so that one test needs outbound network. It runs in CI and skips itself on a machine that
  can't reach Google.

## Accessibility

Target: WCAG 2.1 AA. The automated audit (`@axe-core/playwright`) runs on every page in both
color schemes, including the signed-in states that only exist mid-flow (a running timer, the
submit confirmation, feedback results). Fixes from this pass:

- A **skip link** ("Skip to main content") as the first Tab stop on every page. Every `<main>`
  has the target id and `tabIndex={-1}`, so following the link moves focus, not just scroll.
- A **visible focus ring** everywhere: 2px in the accent color, which has at least 3:1 contrast
  in both themes, instead of the browser's 1px default.
- **Focus management in the submit confirmation.** Opening it focuses "Yes, submit" (described
  by the warning text), "Keep working" or Escape returns focus to "Submit", and loading the page
  never steals focus.
- The suite also checks that every page has a `<title>`. Next.js streams metadata, so after the
  submit redirect the title arrives a moment after the content; the audit waits for it rather
  than flaking.

Automated tools find a fraction of real issues. Already in place from earlier items and covered
by unit tests: labelled form controls, a `role="timer"` countdown with polite warnings at five
minutes and one minute, `role="status"` save messages, score bars hidden from assistive tech
with the number always printed, and a table alternative for the score chart. Not yet done: a
screen-reader walkthrough with NVDA/VoiceOver, and reduced-motion handling (there is no
animation yet).

## Screenshot tour

The README images come from a scripted tour, not hand-made captures, so they can be
regenerated after any UI change:

```bash
npm run build
npm run screenshots   # writes docs/screenshots/*.png
```

`e2e/screenshots/tour.screenshots.ts` runs with its own config
(`playwright.screenshots.config.ts`) on the same production server and fresh database as the
suite. As the `sam` persona it browses the question bank, practices five questions with sample
answers of increasing depth, requests feedback and visits history and the dashboard, in light
and dark mode. Scores come from the deterministic offline evaluator. The browser clock is
fast-forwarded before each answer is saved, so sessions show realistic time spent and a
running countdown without the tour taking an hour. Only the client clock moves: the server
still owns the deadline.

CI runs the tour after the E2E suite and uploads the images as the `screenshots` artifact. A
UI change that breaks the tour fails the build; comparing the artifact with the committed
images shows whether the README needs a refresh.
