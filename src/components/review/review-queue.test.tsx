import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { DueQuestion, ReviewSummary } from "@/lib/review/service";

import { ReviewQueue } from "./review-queue";

vi.mock("@/app/practice/actions", () => ({ startPracticeAction: vi.fn() }));

const NOW = new Date("2026-12-12T09:00:00Z");
const DAY = 86_400_000;

const due = (slug: string, title: string, daysLate: number, lapses = 0): DueQuestion => ({
  slug,
  title,
  category: "SYSTEM_DESIGN",
  difficulty: "HARD",
  dueAt: new Date(NOW.getTime() - daysLate * DAY),
  lastScore: 2,
  lapses,
});

const summary = (overrides: Partial<ReviewSummary>): ReviewSummary => ({
  tracked: 3,
  dueCount: 0,
  due: [],
  nextDueAt: null,
  ...overrides,
});

describe("ReviewQueue", () => {
  it("renders nothing for a user with no scored answers", () => {
    const { container } = render(<ReviewQueue summary={summary({ tracked: 0 })} now={NOW} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("lists due questions with how late they are and starts a review", () => {
    render(
      <ReviewQueue
        summary={summary({
          dueCount: 2,
          due: [due("design-cache", "Design a cache", 3, 2), due("two-sum", "Two sum", 0)],
        })}
        now={NOW}
      />,
    );

    expect(screen.getByText("2 questions due")).toBeInTheDocument();
    const items = screen.getAllByRole("listitem");
    expect(within(items[0]!).getByRole("link", { name: "Design a cache" })).toHaveAttribute(
      "href",
      "/questions/design-cache",
    );
    expect(items[0]).toHaveTextContent("3 days overdue · last score 2/5 · missed 2×");
    expect(items[1]).toHaveTextContent("due today");
    expect(items[1]).not.toHaveTextContent("missed");

    const button = screen.getByRole("button", { name: "Review 2 questions" });
    const form = button.closest("form")!;
    expect(form.querySelector('input[name="mode"]')).toHaveValue("review");
    expect(form.querySelector('input[name="count"]')).toHaveValue("2");
  });

  it("says how many more are waiting and caps one session at the session limit", () => {
    render(
      <ReviewQueue
        summary={summary({ dueCount: 12, due: [due("two-sum", "Two sum", 1)] })}
        now={NOW}
      />,
    );
    expect(screen.getByText(/and 11 more/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Review \d+ questions$/ })).toBeInTheDocument();
    expect(
      screen.getByRole("button").closest("form")!.querySelector('input[name="count"]'),
    ).not.toHaveValue("12");
  });

  it("uses the singular for one question", () => {
    render(<ReviewQueue summary={summary({ dueCount: 1, due: [due("a", "A", 1)] })} now={NOW} />);
    expect(screen.getByText("1 question due")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Review 1 question" })).toBeInTheDocument();
  });

  it("tells a caught-up user when the next one is due", () => {
    render(
      <ReviewQueue summary={summary({ nextDueAt: new Date(NOW.getTime() + 4 * DAY) })} now={NOW} />,
    );
    expect(screen.getByText("All caught up")).toBeInTheDocument();
    expect(screen.getByText(/comes due in 4 days/)).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
