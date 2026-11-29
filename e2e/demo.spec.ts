import type { Page } from "@playwright/test";

import { signInAs } from "./support/auth";
import { expect, test } from "./support/fixtures";

/**
 * Demo mode: a visitor starts a throwaway account from the sign-in page, with no Google
 * account, and gets the full practice flow. Unlike the other specs this one goes through
 * NextAuth's real sign-in endpoint (the demo credentials provider), not a minted cookie.
 */

async function startDemo(page: Page, from = "/signin"): Promise<void> {
  await page.goto(from);
  await page.getByRole("button", { name: "Try the demo" }).click();
}

const demoBanner = (page: Page) => page.getByRole("complementary", { name: "Demo account" });

test("a visitor tries the demo without signing in and practices end to end", async ({
  page,
  expectAccessible,
}) => {
  await test.step("start the demo from a protected page's sign-in redirect", async () => {
    await page.goto("/practice");
    await expect(page).toHaveURL(/\/signin\?callbackUrl=%2Fpractice$/);
    await page.getByRole("button", { name: "Try the demo" }).click();
    await expect(page).toHaveURL(/\/practice$/);
    await expect(demoBanner(page)).toContainText(/deleted in 2[34] hours/);
  });

  await test.step("the dashboard shows a demo account, not an email", async () => {
    await page.goto("/dashboard");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Welcome, Demo candidate");
    await expect(page.getByText("Demo account", { exact: true })).toBeVisible();
    await expect(page.getByText(/demo\.lattice\.invalid/)).toHaveCount(0);
    // The demo banner only appears for demo accounts, so audit it here in both themes.
    await expectAccessible(page);
    await page.emulateMedia({ colorScheme: "dark" });
    await expectAccessible(page);
    await page.emulateMedia({ colorScheme: "light" });
  });

  await test.step("practice, submit and get heuristic feedback", async () => {
    await page.goto("/questions/two-sum");
    await page.getByRole("button", { name: "Practice this question" }).click();
    await expect(page.getByRole("timer")).toBeVisible();
    await expect(demoBanner(page)).toBeVisible();
    await page.getByLabel("Your answer").fill("One pass with a hash map: O(n) time and space.");
    await page.getByRole("button", { name: "Submit", exact: true }).click();
    await page.getByRole("button", { name: "Yes, submit" }).click();
    await expect(page.getByRole("heading", { name: "Session submitted" })).toBeVisible();

    await page.getByRole("button", { name: "Get feedback" }).click();
    const feedback = page.getByRole("region", { name: "Feedback" });
    await expect(feedback.getByText("Offline heuristic (keyword coverage)")).toBeVisible();
  });

  await test.step("the session counts in the demo account's history", async () => {
    await page.goto("/history");
    const pastSessions = page.getByRole("region", { name: "Past sessions" });
    await expect(pastSessions.getByRole("link", { name: "Two Sum" })).toBeVisible();
  });
});

test("every demo visitor gets a private account", async ({ page, browser }) => {
  await startDemo(page, "/signin?callbackUrl=%2Fpractice");
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await expect(page).toHaveURL(/\/practice\/[\w-]+$/);
  const sessionUrl = page.url();

  const other = await browser.newContext();
  try {
    const otherPage = await other.newPage();
    await startDemo(otherPage);
    await expect(otherPage).toHaveURL(/\/dashboard$/);
    const response = await otherPage.goto(sessionUrl);
    expect(response?.status()).toBe(404);
  } finally {
    await other.close();
  }
});

test("a demo user can go back to sign in with Google", async ({ page }) => {
  await startDemo(page);
  await expect(page).toHaveURL(/\/dashboard$/);
  await demoBanner(page).getByRole("link", { name: "Sign in with Google" }).click();

  await expect(page).toHaveURL(/\/signin$/);
  await expect(page.getByText(/signed in to a demo account/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue with Google" })).toBeVisible();
  await page.getByRole("link", { name: "Back to the demo" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
});

test("an expired demo session is signed out with an explanation", async ({
  context,
  page,
  personas,
}) => {
  // A cookie exactly like the demo provider issues, but past its expiry. The persona row
  // stands in for the (already purged) demo account; the session is refused either way.
  await signInAs(context, personas.eve, undefined, { demoExpiresAt: Date.now() - 1000 });

  await page.goto("/history");
  await expect(page).toHaveURL(/\/signin\?callbackUrl=%2Fhistory&error=DemoExpired$/);
  await expect(page.getByRole("main").getByRole("alert")).toHaveText(/Your demo has ended/);
  await expect(page.getByRole("button", { name: "Try the demo" })).toBeVisible();
});
