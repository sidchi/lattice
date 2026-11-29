import { render, screen } from "@testing-library/react";
import { redirect } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getCurrentUser, getSignInMethods } from "@/auth";

import SignInPage from "./page";

vi.mock("@/auth", () => ({ getCurrentUser: vi.fn(), getSignInMethods: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  }),
}));
vi.mock("next-auth/react", () => ({ signIn: vi.fn(), signOut: vi.fn() }));

async function renderPage(params: Record<string, string> = {}) {
  render(await SignInPage({ searchParams: Promise.resolve(params) }));
}

describe("SignInPage", () => {
  beforeEach(() => {
    vi.mocked(getCurrentUser).mockResolvedValue(null);
    vi.mocked(getSignInMethods).mockReturnValue({ google: true, demo: false });
  });

  it("offers Google sign-in when configured", async () => {
    await renderPage();
    expect(screen.getByRole("heading", { level: 1, name: "Sign in" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue with Google" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try the demo" })).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("offers the demo next to Google when demo mode is on", async () => {
    vi.mocked(getSignInMethods).mockReturnValue({ google: true, demo: true });
    await renderPage();
    expect(screen.getByRole("button", { name: "Continue with Google" })).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Or try it without an account" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try the demo" })).toBeInTheDocument();
    expect(screen.getByText(/deleted after 24 hours/)).toBeInTheDocument();
  });

  it("offers only the demo when Google is not configured", async () => {
    vi.mocked(getSignInMethods).mockReturnValue({ google: false, demo: true });
    await renderPage();
    expect(screen.queryByRole("button", { name: "Continue with Google" })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Try it without an account" })).toBeInTheDocument();
    expect(screen.queryByText(/not configured/)).not.toBeInTheDocument();
  });

  it("lets a demo user stay on the page to switch to a real account", async () => {
    vi.mocked(getSignInMethods).mockReturnValue({ google: true, demo: true });
    vi.mocked(getCurrentUser).mockResolvedValue({
      id: "demo_1",
      email: "demo-1@demo.lattice.invalid",
      name: "Demo candidate",
      image: null,
      demoExpiresAt: new Date("2099-01-01T00:00:00.000Z"),
    });
    await renderPage({ callbackUrl: "/history" });
    expect(redirect).not.toHaveBeenCalled();
    expect(screen.getByText(/signed in to a demo account/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to the demo" })).toHaveAttribute(
      "href",
      "/history",
    );
    expect(screen.getByRole("button", { name: "Continue with Google" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try the demo" })).not.toBeInTheDocument();
  });

  it("explains an expired demo", async () => {
    vi.mocked(getSignInMethods).mockReturnValue({ google: false, demo: true });
    await renderPage({ error: "DemoExpired" });
    expect(screen.getByRole("alert")).toHaveTextContent(/demo has ended/);
  });

  it("explains setup when sign-in is not configured", async () => {
    vi.mocked(getSignInMethods).mockReturnValue({ google: false, demo: false });
    await renderPage();
    expect(screen.getByRole("heading", { name: "Sign-in is not configured" })).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("shows a friendly error for NextAuth error codes", async () => {
    await renderPage({ error: "AccessDenied" });
    expect(screen.getByRole("alert")).toHaveTextContent(/verified email/);
  });

  it("sends an already signed-in user to a safe callback URL", async () => {
    vi.mocked(getCurrentUser).mockResolvedValue({
      id: "user_1",
      email: "ada@example.com",
      name: null,
      image: null,
      demoExpiresAt: null,
    });
    await expect(renderPage({ callbackUrl: "https://evil.example" })).rejects.toThrow(
      "NEXT_REDIRECT:/dashboard",
    );
    expect(redirect).toHaveBeenCalledWith("/dashboard");
  });
});
