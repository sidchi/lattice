import { readFileSync } from "node:fs";

import { signInAs } from "./support/auth";
import { expect, test } from "./support/fixtures";

/**
 * Account data rights (roadmap item 18), through a real browser: the export contains the
 * user's own answers and nobody else's, and deleting an account really removes it and signs
 * the browser out.
 */

const ANSWER = "Hash map of value to index in one pass, O(n) time and O(n) space.";

test("the account page is private, and the export is the caller's own data", async ({
  page,
  signIn,
  personas,
  browser,
}) => {
  await test.step("signed out, both are behind sign-in", async () => {
    await page.goto("/account");
    await expect(page).toHaveURL(/\/signin\?callbackUrl=%2Faccount/);
    const response = await page.request.get("/account/export", { maxRedirects: 0 });
    expect(response.status()).toBe(307);
  });

  await signIn("fay");

  await test.step("practice one answer so there is something to export", async () => {
    await page.goto("/questions/two-sum");
    await page.getByRole("button", { name: "Practice this question" }).click();
    await page.getByLabel("Your answer").fill(ANSWER);
    await page.getByRole("button", { name: "Save now" }).click();
    await expect(page.getByRole("status", { name: "Save status" })).toHaveText(/^Saved at /);
  });

  await test.step("the dashboard links to the account page, which lists what is stored", async () => {
    await page.goto("/dashboard");
    await page.getByRole("link", { name: "Account & data" }).click();
    await expect(page).toHaveURL(/\/account$/);
    await expect(page.getByRole("heading", { level: 1, name: "Account & data" })).toBeVisible();
    await expect(page.getByText(`Signed in as ${personas.fay.email}`)).toBeVisible();
  });

  await test.step("the download is a JSON file with this user's answer only", async () => {
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("link", { name: "Download JSON" }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/^lattice-account-\d{4}-\d{2}-\d{2}\.json$/);

    const path = await download.path();
    const text = readFileSync(path, "utf8");
    const body = JSON.parse(text);
    expect(body).toMatchObject({
      format: "lattice-account-export",
      account: { email: personas.fay.email },
    });
    expect(text).toContain(ANSWER);
    expect(text).not.toContain(personas.gus.email);
    expect(text).not.toContain(personas.ben.email);
  });

  await test.step("another signed-in user cannot read it", async () => {
    const other = await browser.newContext();
    await signInAs(other, personas.eve);
    const body = await (await other.request.get("/account/export")).text();
    expect(body).not.toContain(ANSWER);
    expect(body).toContain(personas.eve.email);
    await other.close();
  });
});

test.describe("deleting an account", () => {
  // Destructive: a retry would find the account already gone, so a failure should fail loudly.
  test.describe.configure({ retries: 0 });

  test("needs the typed phrase, then removes the account and signs out", async ({
    page,
    signIn,
    personas,
    browser,
    expectAccessible,
  }) => {
    await signIn("gus");
    await page.goto("/account");
    await expectAccessible(page);

    await test.step("a wrong phrase deletes nothing", async () => {
      await page.getByLabel(/To confirm, type/).fill("delete");
      await page.getByRole("button", { name: "Delete my account" }).click();
      await expect(page.locator("#delete-error")).toContainText("confirmation phrase");
      await page.goto("/dashboard");
      await expect(page.getByRole("heading", { level: 1 })).toContainText("Gus Example");
    });

    // A second browser holding the same (still cryptographically valid) session cookie.
    const stale = await browser.newContext();
    await signInAs(stale, personas.gus);
    const stalePage = await stale.newPage();

    await test.step("the right phrase deletes the account and shows the confirmation", async () => {
      await page.goto("/account");
      await page.getByLabel(/To confirm, type/).fill("Delete my account");
      await page.getByRole("button", { name: "Delete my account" }).click();
      await expect(page).toHaveURL(/\/account-deleted$/);
      await expect(
        page.getByRole("heading", { level: 1, name: "Your account was deleted" }),
      ).toBeVisible();
      await expectAccessible(page);
    });

    await test.step("this browser is signed out", async () => {
      await page.goto("/dashboard");
      await expect(page).toHaveURL(/\/signin/);
    });

    await test.step("another browser's leftover cookie no longer counts as signed in", async () => {
      await stalePage.goto("/account");
      await expect(stalePage).toHaveURL(/\/signin\?callbackUrl=%2Faccount/);
      const response = await stale.request.get("/account/export", { maxRedirects: 0 });
      expect([307, 401]).toContain(response.status());
      await stale.close();
    });
  });
});
