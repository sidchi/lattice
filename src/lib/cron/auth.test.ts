import { describe, expect, it } from "vitest";

import { isAuthorizedCronRequest } from "./auth";

const secret = "c".repeat(32);

describe("isAuthorizedCronRequest", () => {
  it("accepts the exact bearer token", () => {
    expect(isAuthorizedCronRequest(`Bearer ${secret}`, secret)).toBe(true);
  });

  it.each([
    ["no header", null],
    ["a wrong secret", `Bearer ${"x".repeat(32)}`],
    ["a different length", `Bearer ${secret}x`],
    ["a missing scheme", secret],
    ["another scheme", `Basic ${secret}`],
  ])("rejects %s", (_label, header) => {
    expect(isAuthorizedCronRequest(header, secret)).toBe(false);
  });

  it("fails closed when no secret is configured", () => {
    expect(isAuthorizedCronRequest("Bearer ", undefined)).toBe(false);
    expect(isAuthorizedCronRequest("Bearer undefined", undefined)).toBe(false);
  });
});
