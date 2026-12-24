import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireUser } from "@/auth";
import { isAdminUser } from "@/lib/admin/roles";
import { getProgressSummary, type ProgressSummary } from "@/lib/history/service";
import { getReviewSummary } from "@/lib/review/service";

import DashboardPage from "./page";

vi.mock("@/auth", () => ({ requireUser: vi.fn() }));
vi.mock("next-auth/react", () => ({ signIn: vi.fn(), signOut: vi.fn() }));
vi.mock("@/lib/db", () => ({ getPrisma: vi.fn(() => ({})) }));
vi.mock("@/lib/admin/roles", () => ({ isAdminUser: vi.fn() }));
vi.mock("@/lib/history/service", () => ({ getProgressSummary: vi.fn() }));
vi.mock("@/lib/review/service", () => ({ getReviewSummary: vi.fn() }));
vi.mock("@/app/practice/actions", () => ({ startPracticeAction: vi.fn() }));

const emptyProgress: ProgressSummary = {
  sessionsCompleted: 0,
  answersScored: 0,
  averageScore: null,
  timePracticedSec: 0,
  trend: [],
  recentTrend: null,
  weakAreas: [],
  categories: [],
  evaluators: [],
};

beforeEach(() => {
  vi.mocked(isAdminUser).mockResolvedValue(false);
  vi.mocked(getProgressSummary).mockResolvedValue(emptyProgress);
  vi.mocked(getReviewSummary).mockResolvedValue({
    tracked: 0,
    dueCount: 0,
    due: [],
    nextDueAt: null,
  });
});

describe("DashboardPage", () => {
  it("requires a user and greets them", async () => {
    vi.mocked(requireUser).mockResolvedValue({
      id: "user_1",
      email: "ada@example.com",
      name: "Ada Lovelace",
      image: null,
      demoExpiresAt: null,
    });

    render(await DashboardPage());

    expect(requireUser).toHaveBeenCalledWith("/dashboard");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Welcome, Ada Lovelace");
    expect(screen.getByText("Signed in as ada@example.com")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Start practicing" })).toHaveAttribute(
      "href",
      "/practice",
    );
    expect(screen.getByRole("link", { name: "Browse the question bank" })).toHaveAttribute(
      "href",
      "/questions",
    );
    expect(screen.getByRole("link", { name: "Account & data" })).toHaveAttribute(
      "href",
      "/account",
    );
  });

  it("hides the progress snapshot until a session is completed", async () => {
    vi.mocked(requireUser).mockResolvedValue({
      id: "user_1",
      email: "ada@example.com",
      name: "Ada",
      image: null,
      demoExpiresAt: null,
    });
    render(await DashboardPage());
    expect(getProgressSummary).toHaveBeenCalledWith(expect.anything(), "user_1");
    expect(screen.queryByRole("heading", { name: "Your progress" })).not.toBeInTheDocument();
  });

  it("summarizes progress and links to history", async () => {
    vi.mocked(requireUser).mockResolvedValue({
      id: "user_1",
      email: "ada@example.com",
      name: "Ada",
      image: null,
      demoExpiresAt: null,
    });
    vi.mocked(getProgressSummary).mockResolvedValue({
      ...emptyProgress,
      sessionsCompleted: 4,
      answersScored: 6,
      averageScore: 3.25,
      weakAreas: [
        {
          dimension: "tradeoffs",
          label: "Trade-offs",
          averageScore: 2,
          samples: 3,
          criteria: null,
          categories: ["SYSTEM_DESIGN"],
        },
      ],
    });

    render(await DashboardPage());

    expect(screen.getByRole("heading", { name: "Your progress" })).toBeInTheDocument();
    expect(screen.getByText("Sessions completed").nextElementSibling).toHaveTextContent("4");
    expect(screen.getByText("Average score").nextElementSibling).toHaveTextContent("3.3 / 5");
    expect(screen.getByText("Focus area").nextElementSibling).toHaveTextContent("Trade-offs");
    expect(screen.getByRole("link", { name: "History & progress →" })).toHaveAttribute(
      "href",
      "/history",
    );
  });

  it("shows the review queue once there is something to review", async () => {
    vi.mocked(requireUser).mockResolvedValue({
      id: "user_1",
      email: "ada@example.com",
      name: "Ada",
      image: null,
      demoExpiresAt: null,
    });
    vi.mocked(getReviewSummary).mockResolvedValue({
      tracked: 2,
      dueCount: 1,
      due: [
        {
          slug: "two-sum",
          title: "Two sum",
          category: "CODING",
          difficulty: "EASY",
          dueAt: new Date(0),
          lastScore: 2,
          lapses: 1,
        },
      ],
      nextDueAt: null,
    });

    render(await DashboardPage());

    expect(getReviewSummary).toHaveBeenCalledWith(expect.anything(), "user_1", {
      now: expect.any(Date),
    });
    expect(screen.getByRole("heading", { name: "Due for review" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Two sum" })).toHaveAttribute(
      "href",
      "/questions/two-sum",
    );
  });

  it("falls back to the email when the profile has no name", async () => {
    vi.mocked(requireUser).mockResolvedValue({
      id: "user_1",
      email: "ada@example.com",
      name: null,
      image: null,
      demoExpiresAt: null,
    });
    render(await DashboardPage());
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Welcome, ada@example.com");
  });

  it("propagates the sign-in redirect", async () => {
    vi.mocked(requireUser).mockRejectedValue(new Error("NEXT_REDIRECT:/signin"));
    await expect(DashboardPage()).rejects.toThrow("NEXT_REDIRECT:/signin");
  });

  describe("manage questions link", () => {
    const signIn = () =>
      vi.mocked(requireUser).mockResolvedValue({
        id: "user_1",
        email: "ada@example.com",
        name: "Ada",
        image: null,
        demoExpiresAt: null,
      });

    it("is shown to admins", async () => {
      signIn();
      vi.mocked(isAdminUser).mockResolvedValue(true);

      render(await DashboardPage());

      expect(screen.getByRole("link", { name: "Manage questions" })).toHaveAttribute(
        "href",
        "/admin/questions",
      );
      expect(isAdminUser).toHaveBeenCalledWith(expect.anything(), "user_1");
    });

    it("is not shown to anyone else", async () => {
      signIn();

      render(await DashboardPage());

      expect(screen.queryByRole("link", { name: "Manage questions" })).not.toBeInTheDocument();
    });
  });
});
