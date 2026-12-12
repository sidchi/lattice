import { describe, expect, it } from "vitest";

import { isProtectedPath } from "@/lib/auth/paths";

import {
  feedbackStatusHref,
  feedbackStatusMessage,
  formatRetryIn,
  PRACTICE_PATH,
  practiceHref,
  startErrorMessage,
} from "./paths";

describe("practice paths", () => {
  it("builds session URLs under the protected /practice prefix", () => {
    expect(practiceHref("cm123")).toBe("/practice/cm123");
    expect(isProtectedPath(PRACTICE_PATH)).toBe(true);
    expect(isProtectedPath(practiceHref("cm123"))).toBe(true);
  });

  it("encodes ids, so a crafted id cannot change the path", () => {
    expect(practiceHref("../admin")).toBe("/practice/..%2Fadmin");
  });
});

describe("startErrorMessage", () => {
  it("maps known codes", () => {
    expect(startErrorMessage("no_questions")).toMatch(/No questions match/);
    expect(startErrorMessage(["invalid", "no_questions"])).toMatch(/wasn't valid/);
    expect(startErrorMessage("nothing_due")).toMatch(/Nothing is due/);
  });

  it("ignores unknown codes, including prototype keys", () => {
    expect(startErrorMessage(undefined)).toBeNull();
    expect(startErrorMessage("")).toBeNull();
    expect(startErrorMessage("<script>")).toBeNull();
    expect(startErrorMessage("constructor")).toBeNull();
  });
});

describe("feedbackStatusMessage", () => {
  it("maps known codes and ignores everything else", () => {
    expect(feedbackStatusMessage(["not_submitted"])).toMatch(/once the session is submitted/);
    // Codes from before feedback became asynchronous are no longer produced: old links
    // render no message rather than a stale one.
    expect(feedbackStatusMessage("failed")).toBeNull();
    expect(feedbackStatusMessage("in_progress")).toBeNull();
    expect(feedbackStatusMessage(undefined)).toBeNull();
    expect(feedbackStatusMessage("toString")).toBeNull();
  });
});

describe("feedback rate limiting", () => {
  const now = new Date("2026-12-06T12:00:00.000Z");
  const inMinutes = (n: number) => new Date(now.getTime() + n * 60_000).toISOString();

  it("puts the outcome and the retry time in the review URL", () => {
    expect(feedbackStatusHref("cm1", "not_submitted")).toBe("/practice/cm1?feedback=not_submitted");
    expect(feedbackStatusHref("cm1", "rate_limited", { retryAt: new Date(inMinutes(7)) })).toBe(
      "/practice/cm1?feedback=rate_limited&retryAt=2026-12-06T12%3A07%3A00.000Z",
    );
  });

  it("says when to try again, relative to now", () => {
    expect(feedbackStatusMessage("rate_limited", { retryAt: inMinutes(7), now })).toBe(
      "You've used your feedback budget for now. Try again in about 7 minutes.",
    );
    expect(feedbackStatusMessage("rate_limited", { retryAt: [inMinutes(0.5)], now })).toMatch(
      /in less than a minute\.$/,
    );
    expect(feedbackStatusMessage("rate_limited", { retryAt: inMinutes(-1), now })).toMatch(
      /You can try again now\.$/,
    );
  });

  it("falls back to a generic hint for a missing or tampered retry time", () => {
    for (const retryAt of [undefined, "", "soon", "<script>"]) {
      expect(feedbackStatusMessage("rate_limited", { retryAt, now })).toMatch(
        /Try again in a few minutes\.$/,
      );
    }
  });

  it.each([
    [0, "in less than a minute"],
    [59_999, "in less than a minute"],
    [60_000, "in about 1 minute"],
    [61_000, "in about 2 minutes"],
    [89 * 60_000, "in about 89 minutes"],
    [90 * 60_000, "in about 2 hours"],
    [5 * 3_600_000, "in about 5 hours"],
  ])("formats %i ms as %s", (ms, text) => {
    expect(formatRetryIn(ms)).toBe(text);
  });
});
