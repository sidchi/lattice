import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireUser } from "@/auth";

import AccountPage from "./page";

vi.mock("@/auth", () => ({ requireUser: vi.fn() }));
vi.mock("./actions", () => ({ deleteAccountAction: vi.fn() }));
const counts = vi.hoisted(() => ({ sessions: 3, answers: 7, cards: 2 }));
vi.mock("@/lib/db", () => ({
  getPrisma: vi.fn(() => ({
    practiceSession: { count: vi.fn(async () => counts.sessions) },
    answer: { count: vi.fn(async () => counts.answers) },
    reviewCard: { count: vi.fn(async () => counts.cards) },
  })),
}));

beforeEach(() => {
  Object.assign(counts, { sessions: 3, answers: 7, cards: 2 });
  vi.mocked(requireUser).mockResolvedValue({
    id: "user_1",
    email: "ada@example.com",
    name: "Ada",
    image: null,
    demoExpiresAt: null,
  });
});

describe("AccountPage", () => {
  it("requires sign-in, returning to /account", async () => {
    render(await AccountPage());
    expect(requireUser).toHaveBeenCalledWith("/account");
  });

  it("shows what is stored about the user", async () => {
    render(await AccountPage());

    expect(screen.getByText("Signed in as ada@example.com")).toBeInTheDocument();
    const stored = screen.getByRole("region", { name: "What we store" });
    expect(stored).toHaveTextContent("Practice sessions3");
    expect(stored).toHaveTextContent("Answers7");
    expect(stored).toHaveTextContent("Review cards2");
  });

  it("offers the export as a plain download link", async () => {
    render(await AccountPage());
    const link = screen.getByRole("link", { name: "Download JSON" });
    expect(link).toHaveAttribute("href", "/account/export");
    expect(link).toHaveAttribute("download");
  });

  it("explains what deletion removes, and that it cannot be undone", async () => {
    render(await AccountPage());
    const section = screen.getByRole("region", { name: "Delete your account" });
    expect(section).toHaveTextContent("all 3 sessions");
    expect(section).toHaveTextContent(/cannot be undone/);
    expect(screen.getByLabelText(/To confirm, type/)).toBeInTheDocument();
  });

  it("uses the singular for one session and labels a demo account as such", async () => {
    counts.sessions = 1;
    vi.mocked(requireUser).mockResolvedValue({
      id: "demo_1",
      email: "demo-1@demo.lattice.invalid",
      name: null,
      image: null,
      demoExpiresAt: new Date("2099-01-01T00:00:00.000Z"),
    });
    render(await AccountPage());
    expect(screen.getByText("Demo account")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Delete your account" })).toHaveTextContent(
      "all 1 session",
    );
  });
});
