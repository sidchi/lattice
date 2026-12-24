import { describe, expect, it, vi } from "vitest";

import { clearSessionCookies } from "./session-cookies";

function jar(...names: string[]) {
  return { getAll: () => names.map((name) => ({ name })), delete: vi.fn() };
}

describe("clearSessionCookies", () => {
  it("deletes the session token over HTTP and HTTPS, including chunked tokens", () => {
    const cookies = jar(
      "next-auth.session-token",
      "__Secure-next-auth.session-token",
      "next-auth.session-token.0",
      "__Secure-next-auth.session-token.1",
    );
    expect(clearSessionCookies(cookies)).toBe(4);
    expect(cookies.delete).toHaveBeenCalledTimes(4);
    expect(cookies.delete).toHaveBeenCalledWith("next-auth.session-token.0");
  });

  it("leaves every other cookie alone", () => {
    const cookies = jar(
      "next-auth.csrf-token",
      "next-auth.callback-url",
      "theme",
      "x-next-auth.session-token",
      "next-auth.session-token.abc",
    );
    expect(clearSessionCookies(cookies)).toBe(0);
    expect(cookies.delete).not.toHaveBeenCalled();
  });
});
