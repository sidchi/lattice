import { describe, expect, it } from "vitest";

import { isProtectedPath } from "@/lib/auth/paths";

import {
  ACCOUNT_DELETED_PATH,
  ACCOUNT_EXPORT_PATH,
  ACCOUNT_PATH,
  DELETE_CONFIRMATION_PHRASE,
  isDeletionConfirmed,
} from "./paths";

describe("account paths", () => {
  it("protects the account page and its export, but not the post-deletion page", () => {
    expect(isProtectedPath(ACCOUNT_PATH)).toBe(true);
    expect(isProtectedPath(ACCOUNT_EXPORT_PATH)).toBe(true);
    // A signed-out visitor must be able to read the confirmation.
    expect(isProtectedPath(ACCOUNT_DELETED_PATH)).toBe(false);
  });
});

describe("isDeletionConfirmed", () => {
  it.each([
    DELETE_CONFIRMATION_PHRASE,
    "Delete My Account",
    "  delete   my account\n",
    "DELETE MY ACCOUNT",
  ])("accepts %j", (typed) => {
    expect(isDeletionConfirmed(typed)).toBe(true);
  });

  it.each(["", "delete", "delete my account please", "delete my accounts", null, undefined, 42])(
    "rejects %j",
    (typed) => {
      expect(isDeletionConfirmed(typed)).toBe(false);
    },
  );
});
