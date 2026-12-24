import { getServerSession } from "next-auth";
import { notFound, redirect } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-auth", () => ({ getServerSession: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  }),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));
vi.mock(import("@/lib/admin/roles"), async (importOriginal) => ({
  ...(await importOriginal()),
  isAdminUser: vi.fn(),
}));
vi.mock("next/server", () => ({ connection: vi.fn(async () => undefined) }));
// Keep Prisma out of these tests: the store is never called without a real sign-in. The only
// query is the "does this user still exist" check in getCurrentUser, faked by `userExists`.
const userExists = vi.hoisted(() => vi.fn(async () => true));
vi.mock("@/lib/db", () => ({
  getPrisma: vi.fn(() => ({
    user: { findUnique: vi.fn(async () => ((await userExists()) ? { id: "found" } : null)) },
  })),
}));

const configured = {
  NEXTAUTH_SECRET: "s".repeat(32),
  GOOGLE_CLIENT_ID: "client-id",
  GOOGLE_CLIENT_SECRET: "client-secret",
  DEMO_MODE: "",
};

/** `src/auth.ts` and `env.ts` cache per process, so each test gets fresh modules. */
async function loadAuth(env: Record<string, string> = configured) {
  vi.resetModules();
  for (const key of Object.keys(configured)) vi.stubEnv(key, "");
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  return import("./auth");
}

describe("src/auth", () => {
  beforeEach(() => {
    vi.mocked(getServerSession).mockReset();
    userExists.mockReset();
    userExists.mockResolvedValue(true);
  });

  it("disables auth when Google OAuth is not configured", async () => {
    const auth = await loadAuth({});
    expect(auth.isAuthEnabled()).toBe(false);
    expect(await auth.getCurrentUser()).toBeNull();
    expect(getServerSession).not.toHaveBeenCalled();
  });

  it("builds options once when configured", async () => {
    const auth = await loadAuth();
    expect(auth.isAuthEnabled()).toBe(true);
    expect(auth.getAuthOptions()).toBe(auth.getAuthOptions());
  });

  it("returns the session user", async () => {
    const auth = await loadAuth();
    vi.mocked(getServerSession).mockResolvedValue({
      expires: "2099-01-01T00:00:00.000Z",
      user: { id: "user_1", email: "ada@example.com", name: "Ada" },
    });
    expect(await auth.getCurrentUser()).toEqual({
      id: "user_1",
      email: "ada@example.com",
      name: "Ada",
      image: null,
      demoExpiresAt: null,
    });
  });

  it("treats a valid session for a deleted user as signed out", async () => {
    const auth = await loadAuth();
    userExists.mockResolvedValue(false);
    vi.mocked(getServerSession).mockResolvedValue({
      expires: "2099-01-01T00:00:00.000Z",
      user: { id: "user_gone", email: "ada@example.com" },
    });
    expect(await auth.getCurrentUser()).toBeNull();
    await expect(auth.requireUser("/account")).rejects.toThrow(
      "NEXT_REDIRECT:/signin?callbackUrl=%2Faccount",
    );
  });

  it("requireUser returns the user when signed in", async () => {
    const auth = await loadAuth();
    vi.mocked(getServerSession).mockResolvedValue({
      expires: "2099-01-01T00:00:00.000Z",
      user: { id: "user_1", email: "ada@example.com" },
    });
    await expect(auth.requireUser("/dashboard")).resolves.toMatchObject({ id: "user_1" });
  });

  it("requireUser redirects to sign-in with a return path when signed out", async () => {
    const auth = await loadAuth();
    vi.mocked(getServerSession).mockResolvedValue(null);
    await expect(auth.requireUser("/history")).rejects.toThrow(
      "NEXT_REDIRECT:/signin?callbackUrl=%2Fhistory",
    );
    expect(redirect).toHaveBeenCalledWith("/signin?callbackUrl=%2Fhistory");
  });

  it("reports which sign-in methods are offered", async () => {
    expect((await loadAuth()).getSignInMethods()).toEqual({ google: true, demo: false });
    expect((await loadAuth({})).getSignInMethods()).toEqual({ google: false, demo: false });
    const demoOnly = await loadAuth({ NEXTAUTH_SECRET: "s".repeat(32), DEMO_MODE: "true" });
    expect(demoOnly.isAuthEnabled()).toBe(true);
    expect(demoOnly.getSignInMethods()).toEqual({ google: false, demo: true });
  });

  it("returns a demo user's expiry as a Date", async () => {
    const auth = await loadAuth({ NEXTAUTH_SECRET: "s".repeat(32), DEMO_MODE: "true" });
    const expiresAt = Date.parse("2099-01-01T00:00:00.000Z");
    vi.mocked(getServerSession).mockResolvedValue({
      expires: "2099-01-01T00:00:00.000Z",
      user: { id: "demo_1", email: "demo-1@demo.lattice.invalid", demoExpiresAt: expiresAt },
    });
    expect(await auth.getCurrentUser()).toMatchObject({
      id: "demo_1",
      demoExpiresAt: new Date(expiresAt),
    });
  });

  describe("requireAdmin", () => {
    const signedIn = () =>
      vi.mocked(getServerSession).mockResolvedValue({
        expires: "2099-01-01T00:00:00.000Z",
        user: { id: "user_1", email: "ada@example.com" },
      });

    it("returns the user when they hold the admin role", async () => {
      const auth = await loadAuth();
      const { isAdminUser } = await import("@/lib/admin/roles");
      vi.mocked(isAdminUser).mockResolvedValue(true);
      signedIn();

      await expect(auth.requireAdmin("/admin/questions")).resolves.toMatchObject({ id: "user_1" });
      expect(isAdminUser).toHaveBeenCalledWith(expect.anything(), "user_1");
    });

    it("answers 404 to a signed-in user who is not an admin", async () => {
      const auth = await loadAuth();
      const { isAdminUser } = await import("@/lib/admin/roles");
      vi.mocked(isAdminUser).mockResolvedValue(false);
      signedIn();

      await expect(auth.requireAdmin("/admin/questions")).rejects.toThrow("NEXT_NOT_FOUND");
      expect(notFound).toHaveBeenCalled();
    });

    it("sends a signed-out visitor to sign-in before checking any role", async () => {
      const auth = await loadAuth();
      const { isAdminUser } = await import("@/lib/admin/roles");
      vi.mocked(getServerSession).mockResolvedValue(null);

      await expect(auth.requireAdmin("/admin/questions")).rejects.toThrow(
        "NEXT_REDIRECT:/signin?callbackUrl=%2Fadmin%2Fquestions",
      );
      expect(isAdminUser).not.toHaveBeenCalled();
    });
  });
});
