// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { loadHistoryPage } from "@/lib/history/page-data";
import { parseQuestionFilters } from "@/lib/questions/filters";
import { loadQuestionBankPage } from "@/lib/questions/repository";
import { seedQuestionBank } from "@/lib/seed/seed";
import { createTestDatabase, type TestDatabase } from "@/test/db";
import { createPracticeHistory } from "@/test/practice-history";
import { countQueries } from "@/test/query-count";

import { loadBudgets } from "./budgets";

/**
 * Query budgets (roadmap item 19). The two pages that read the most data must run a fixed
 * number of queries however much data there is: an N+1 (one query per session, per
 * question, per company) is the usual way a list page slows down, and it is invisible in a
 * test with three rows. So each test measures the same page over a small and a large data set
 * and asserts both that the counts are equal and that they stay within `perf/budgets.json`.
 */

const budgets = loadBudgets();
const NOW = new Date("2026-12-20T12:00:00Z");

let db: TestDatabase;

beforeAll(async () => {
  db = await createTestDatabase();
  await seedQuestionBank(db.prisma);
});

afterAll(async () => {
  await db.dispose();
});

async function practiceHistory(email: string, sessions: number): Promise<string> {
  const { id } = await db.prisma.user.create({ data: { email } });
  await createPracticeHistory(db.prisma, id, sessions, NOW);
  return id;
}

describe("/history", () => {
  it("runs a constant number of queries, whatever the size of the history", async () => {
    const small = await practiceHistory("small@example.com", 2);
    const large = await practiceHistory("large@example.com", 45);

    const views = [
      { name: "default", query: {}, budget: budgets.queries.history },
      {
        name: "evaluator filter",
        query: { scoredBy: "heuristic-v1" },
        budget: budgets.queries.historyFiltered,
      },
      { name: "a later page", query: { page: "3" }, budget: budgets.queries.history },
    ];
    for (const view of views) {
      const onSmall = await countQueries(() => loadHistoryPage(db.prisma, small, view.query, NOW));
      const onLarge = await countQueries(() => loadHistoryPage(db.prisma, large, view.query, NOW));

      // The pages really did different amounts of work.
      expect(onSmall.result.history.total).toBe(2);
      expect(onLarge.result.history.total).toBe(45);
      expect(onLarge.result.history.items.length).toBeGreaterThan(0);

      expect(onLarge.queries, `${view.name}: scales with the data`).toBe(onSmall.queries);
      expect(onLarge.queries, `${view.name}: over budget`).toBeLessThanOrEqual(view.budget);
    }
  });

  it("applies the evaluator filter (so the filtered view above is the one measured)", async () => {
    const userId = await practiceHistory("filter@example.com", 6);
    const filtered = await loadHistoryPage(db.prisma, userId, { scoredBy: "heuristic-v1" }, NOW);
    expect(filtered.evaluator).toBe("heuristic-v1");
  });
});

describe("/questions", () => {
  it("runs a constant number of queries for every filter and page", async () => {
    const views = [
      { name: "unfiltered", params: {} },
      { name: "category", params: { category: "coding" } },
      { name: "difficulty and category", params: { category: "coding", difficulty: "easy" } },
      { name: "second page", params: { page: "2" } },
    ];

    const counts = new Map<string, number>();
    for (const view of views) {
      const { result, queries } = await countQueries(() =>
        loadQuestionBankPage(db.prisma, parseQuestionFilters(view.params)),
      );
      expect(result.result.items.length, `${view.name}: returned nothing`).toBeGreaterThan(0);
      counts.set(view.name, queries);
    }

    expect(Object.fromEntries(counts)).toEqual(
      Object.fromEntries(views.map((view) => [view.name, counts.get("unfiltered")])),
    );
    expect(counts.get("unfiltered")!).toBeLessThanOrEqual(budgets.queries.questionBank);
  });
});
