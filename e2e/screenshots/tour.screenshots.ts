/**
 * Captures the README screenshots by walking through the real app: browse the question bank,
 * practice five questions with answers of improving quality, get rubric feedback, and look at
 * history and the dashboard.
 *
 *   npm run build && npm run screenshots
 *
 * Everything runs against the production build and a fresh database (see
 * playwright.screenshots.config.ts), with the offline heuristic evaluator, so a re-run gives
 * the same scores. All answers are sample text written for this tour.
 */
import path from "node:path";

import type { Page } from "@playwright/test";

import { expect, test } from "../support/fixtures";

const OUT_DIR = path.resolve(__dirname, "../../docs/screenshots");

async function capture(page: Page, name: string, options: { fullPage?: boolean } = {}) {
  // The skip link is the first focusable element; make sure nothing is focused or hovered.
  await page.mouse.move(0, 0);
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    window.scrollTo(0, 0);
  });
  await expect(page).toHaveTitle(/\S/);
  await page.screenshot({ path: path.join(OUT_DIR, `${name}.png`), ...options });
}

type TourAnswer = {
  slug: string;
  title: string;
  /**
   * Minutes the candidate "spends" before saving (fast-forwarded on the browser clock). Must
   * stay under the question's time box (behavioral: 8), or the runner auto-submits.
   */
  minutes: number;
  /** Paragraphs, joined by blank lines. */
  answer: string[];
};

/** Oldest first. The answers get more complete, so the history shows an upward trend. */
const SESSIONS: TourAnswer[] = [
  {
    slug: "valid-parentheses",
    title: "Valid parentheses",
    minutes: 6,
    answer: ["Use a stack. Push opening brackets and pop when a closing one matches."],
  },
  {
    slug: "missed-deadline",
    title: "Missing a deadline",
    minutes: 3,
    answer: [
      "Situation: our team committed to a data migration by the end of the quarter. I underestimated the backfill and we slipped by two weeks.",
      "Action: I told my manager early and split the work so the critical tables moved first.",
    ],
  },
  {
    slug: "design-rate-limiter",
    title: "Design a distributed rate limiter",
    minutes: 24,
    answer: [
      "Requirements: per-API-key limits, about 10k requests per second, low latency.",
      "Architecture: the gateway asks a rate-limit service, which keeps token buckets in a Redis cluster. Rules are stored in Postgres and cached in memory on every node.",
      "Scalability: shard keys across Redis by consistent hashing, with a replica per shard.",
      "Trade-off: a sliding-window log is exact but expensive in memory, so I chose token buckets.",
    ],
  },
  {
    slug: "production-incident",
    title: "Handling a production incident",
    minutes: 6,
    answer: [
      "Situation: checkout error rates jumped to 8% during a Friday evening peak, and I was the on-call engineer for the payments service. Every minute cost real revenue.",
      "Task: restore checkout first, then find the root cause.",
      "Actions: I declared an incident, paged the database on-call, and rolled back the deploy from that afternoon, which brought errors down within ten minutes. I then traced the cause to a connection-pool setting that halved our database connections, and I wrote a load test that reproduced it.",
      "Impact: checkout recovered in 14 minutes; the fix and a new pre-deploy load test shipped on Monday, and we have not had a pool-exhaustion incident since.",
      "Reflection: I learned to treat config changes like code: reviewed, tested and rolled out gradually. I would page the database team sooner next time.",
    ],
  },
  {
    slug: "design-payment-idempotency",
    title: "Design idempotent payment APIs",
    minutes: 31,
    answer: [
      "Requirements: clients may retry any charge request (timeouts, mobile networks), and a retry must never charge the card twice. Target: 2k charges per second, p99 under 300 ms, and exactly-once effects even when the processor or our database fails mid-request.",
      "Architecture: the client sends an Idempotency-Key header with every charge. The payments API inserts (merchant_id, key) into an idempotency table in Postgres with a unique constraint, together with a hash of the request body, before calling the processor. A duplicate key returns the stored response; a different body returns 422. The charge runs as a small state machine (started, processor_called, succeeded or failed), and each step is recorded in the same transaction as its side effect. A recovery worker picks up records stuck in processor_called and asks the processor for the outcome using our own idempotency key, so a crash never leaves a double charge.",
      "Scalability and reliability: partition the idempotency table by merchant; keys expire after 24 hours; Postgres replicas with automatic failover; retries to the processor use exponential backoff with jitter and a circuit breaker per processor.",
      "Trade-offs: storing keys in Postgres instead of Redis costs a few milliseconds of latency, but the key and the charge commit atomically, which is the whole point. The downside is write load on the primary, which partitioning addresses.",
      "In summary: make the key the unit of work, persist before side effects, and reconcile anything in flight.",
    ],
  },
];

async function practice(page: Page, { slug, title, minutes, answer }: TourAnswer): Promise<void> {
  await page.goto(`/questions/${slug}`);
  await page.getByRole("button", { name: "Practice this question" }).click();
  await expect(page.getByRole("heading", { level: 2, name: title })).toBeVisible();
  // Only the browser's clock moves: the countdown runs down and the runner credits the
  // elapsed time to the question on screen. The server's deadline is never at risk.
  await page.clock.fastForward(`${String(minutes).padStart(2, "0")}:07`);
  const editor = page.getByLabel("Your answer");
  await editor.fill(answer.join("\n\n"));
  await page.getByRole("button", { name: "Save now" }).click();
  await expect(page.getByRole("status", { name: "Save status" })).toHaveText(/^Saved at /);
  await editor.evaluate((element) => (element.scrollTop = 0));
}

async function submitAndScore(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Submit", exact: true }).click();
  await page.getByRole("button", { name: "Yes, submit" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Session submitted" })).toBeVisible();
  await page.getByRole("button", { name: "Get feedback" }).click();
  // Feedback is generated asynchronously; "Regenerate" only returns once every answer has it.
  await expect(page.getByRole("button", { name: "Regenerate feedback" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Feedback" }).first()).toBeVisible();
}

test("README screenshot tour", async ({ page, browser, signIn }) => {
  await test.step("signed out: landing, sign-in, question bank", async () => {
    await page.goto("/");
    await capture(page, "landing");

    await page.goto("/signin");
    await expect(page.getByRole("button", { name: "Try the demo" })).toBeVisible();
    await capture(page, "signin");

    await page.goto("/questions?category=system-design");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await capture(page, "question-bank");

    await page.goto("/questions/design-payment-idempotency");
    await capture(page, "question-detail");
  });

  await signIn("sam");
  // A controllable browser clock (time still flows normally) so sessions show realistic
  // time spent and a running countdown instead of 0 s and a full timer.
  await page.clock.install();

  await test.step("build up a practice history", async () => {
    for (const session of SESSIONS.slice(0, -1)) {
      await practice(page, session);
      await submitAndScore(page);
    }
  });

  await test.step("a timed session in progress, then its feedback", async () => {
    await practice(page, SESSIONS[SESSIONS.length - 1]);
    await capture(page, "practice-session");

    await submitAndScore(page);
    await capture(page, "feedback", { fullPage: true });
  });

  await test.step("history and dashboard", async () => {
    await page.goto("/history");
    await expect(page.getByRole("img", { name: /^Average score per session/ })).toBeVisible();
    await capture(page, "history", { fullPage: true });

    await page.goto("/dashboard");
    await expect(page.getByRole("region", { name: "Your progress" })).toBeVisible();
    await capture(page, "dashboard");
  });

  await test.step("dark mode", async () => {
    const { baseURL, locale, timezoneId } = test.info().project.use;
    const context = await browser.newContext({
      baseURL,
      locale,
      timezoneId,
      viewport: page.viewportSize(),
      deviceScaleFactor: 2,
      colorScheme: "dark",
      storageState: await page.context().storageState(),
    });
    try {
      const dark = await context.newPage();
      await dark.goto("/history");
      await expect(dark.getByRole("img", { name: /^Average score per session/ })).toBeVisible();
      await capture(dark, "history-dark");
    } finally {
      await context.close();
    }
  });
});
