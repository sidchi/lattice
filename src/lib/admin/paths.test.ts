import { describe, expect, it } from "vitest";

import { adminQuestionHref, ADMIN_QUESTIONS_PATH, savedMessage } from "./paths";

describe("adminQuestionHref", () => {
  it("links to a question's editor, with an optional saved marker", () => {
    expect(adminQuestionHref("two-sum")).toBe("/admin/questions/two-sum");
    expect(adminQuestionHref("two-sum", "updated")).toBe("/admin/questions/two-sum?saved=updated");
  });

  it("encodes the slug", () => {
    expect(adminQuestionHref("a/b")).toBe(`${ADMIN_QUESTIONS_PATH}/a%2Fb`);
  });
});

describe("savedMessage", () => {
  it.each(["created", "updated", "unchanged"])("explains %s", (value) => {
    expect(savedMessage(value)).toEqual(expect.any(String));
  });

  it("explains a version bump", () => {
    expect(savedMessage("updated")).toMatch(/new version/);
  });

  it("ignores unknown or missing values, and takes the first of several", () => {
    expect(savedMessage("<script>")).toBeNull();
    expect(savedMessage(undefined)).toBeNull();
    expect(savedMessage(["created", "x"])).toBe(savedMessage("created"));
  });
});
