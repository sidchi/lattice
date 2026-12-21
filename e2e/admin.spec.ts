import { expect, test } from "./support/fixtures";

/**
 * The admin question tools (roadmap item 17), through a real browser: who can reach them, that
 * an edit makes a new version, and that a practice session started before the edit still shows
 * the question as it was asked.
 */

test("only admins can reach the admin tools", async ({ page, signIn }) => {
  await signIn("eve");

  const response = await page.goto("/admin/questions");
  expect(response?.status()).toBe(404);
  await expect(page.getByRole("link", { name: "New question" })).toHaveCount(0);

  const exported = await page.request.get("/admin/questions/export");
  expect(exported.status()).toBe(404);

  await page.goto("/dashboard");
  await expect(page.getByRole("link", { name: "Manage questions" })).toHaveCount(0);
});

test("a signed-out visitor is sent to sign in", async ({ page }) => {
  await page.goto("/admin/questions");
  await expect(page).toHaveURL(/\/signin\?callbackUrl=%2Fadmin%2Fquestions/);
});

test("an admin creates a question, edits it, and earlier sessions keep the wording they saw", async ({
  page,
  signIn,
  expectAccessible,
}) => {
  await signIn("root");
  // Unique per run, so a retry against the same database does not collide with a slug in use.
  const slug = `e2e-queue-${Date.now()}`;
  const original = "Design a durable job queue with retries, delays and a dead-letter state.";
  const revised = "Design a durable job queue. Explain exactly-once delivery and ordering too.";

  await test.step("the dashboard links to the admin area", async () => {
    await page.goto("/dashboard");
    await page.getByRole("link", { name: "Manage questions" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Manage questions" })).toBeVisible();
    await expectAccessible(page);
  });

  await test.step("create a question", async () => {
    await page.getByRole("link", { name: "New question" }).click();
    await expectAccessible(page);
    await page.getByLabel("Slug").fill(slug);
    await page.getByLabel("Title", { exact: true }).fill("Design a job queue (e2e)");
    await page.getByLabel("Prompt").fill(original);
    await page.getByRole("checkbox", { name: "Stripe" }).check();
    await page.getByRole("button", { name: "Create question" }).click();

    await expect(page).toHaveURL(new RegExp(`/admin/questions/${slug}\\?saved=created`));
    await expect(page.getByRole("status")).toHaveText("Question created.");
    await expect(page.getByText(/^Version 1\./)).toBeVisible();
    await expectAccessible(page);
  });

  await test.step("a problem is explained and the typed values are kept", async () => {
    await page.goto("/admin/questions/new");
    await page.getByLabel("Slug").fill("Not A Slug");
    await page.getByLabel("Title", { exact: true }).fill("Keep this title");
    await page.getByLabel("Prompt").fill("A prompt that is long enough to be valid.");
    await page.getByRole("button", { name: "Create question" }).click();

    // Next.js keeps its own empty role="alert" route announcer on every page.
    const alert = page.getByRole("alert").filter({ hasText: "This was not saved." });
    await expect(alert).toContainText("This was not saved.");
    await expect(alert).toContainText("slug: must be lowercase kebab-case");
    await expect(page.getByLabel("Title", { exact: true })).toHaveValue("Keep this title");
  });

  let sessionUrl = "";
  await test.step("a candidate-side session starts on version 1", async () => {
    await page.goto(`/questions/${slug}`);
    await page.getByRole("button", { name: "Practice this question" }).click();
    await expect(page.getByRole("timer")).toBeVisible();
    sessionUrl = page.url();
    await expect(page.getByText(original)).toBeVisible();
  });

  await test.step("editing the prompt makes version 2", async () => {
    await page.goto(`/admin/questions/${slug}`);
    await page.getByLabel("Prompt").fill(revised);
    await page.getByRole("button", { name: "Save changes" }).click();

    await expect(page.getByRole("status")).toContainText("new version");
    await expect(page.getByText(/^Version 2\./)).toBeVisible();
    const versions = page.getByRole("table", { name: /Versions of this question/ });
    await expect(versions.getByRole("row")).toHaveCount(3); // header, v2 (current), v1
    await expect(versions.getByText("(current)")).toBeVisible();
  });

  await test.step("the earlier session still shows the original wording", async () => {
    await page.goto(sessionUrl);
    await expect(page.getByText(original)).toBeVisible();
    await expect(page.getByText(revised)).toHaveCount(0);
  });

  await test.step("a new session and the public page show the revised wording", async () => {
    await page.goto(`/questions/${slug}`);
    await expect(page.getByText(revised)).toBeVisible();
    await page.getByRole("button", { name: "Practice this question" }).click();
    await expect(page.getByRole("timer")).toBeVisible();
    await expect(page.getByText(revised)).toBeVisible();
  });
});

test("the question bank downloads as JSON and its import previews without writing", async ({
  page,
  signIn,
  expectAccessible,
}) => {
  await signIn("root");

  const download = await page.request.get("/admin/questions/export");
  expect(download.status()).toBe(200);
  expect(download.headers()["content-disposition"]).toMatch(
    /^attachment; filename="lattice-questions-/,
  );
  const bank = await download.text();
  expect(JSON.parse(bank)).toMatchObject({ format: "lattice-question-bank", formatVersion: 1 });

  await page.goto("/admin/questions/import");
  await expectAccessible(page);
  await page.getByLabel("Question bank file (JSON)").setInputFiles({
    name: "bank.json",
    mimeType: "application/json",
    buffer: Buffer.from(bank),
  });
  await page.getByRole("button", { name: "Preview import" }).click();

  await expect(page.getByRole("heading", { name: "Preview" })).toBeVisible();
  // Re-importing the bank as exported changes nothing.
  await expect(
    page.getByText(/Would import: 0 new, 0 with a new version, \d+ unchanged/),
  ).toBeVisible();
  await expectAccessible(page);
});
