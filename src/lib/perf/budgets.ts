import { readFileSync } from "node:fs";
import path from "node:path";

import { z } from "zod";

/**
 * The performance budgets, read from `perf/budgets.json`: the single place a budget is
 * raised or lowered, shared by the query-count tests and the bundle check
 * (`npm run perf:bundle`). The Lighthouse budgets live in `lighthouserc.cjs`, which is
 * configuration for a tool that reads its own file. See docs/performance.md.
 */
const count = z.number().int().positive();

export const budgetsSchema = z.object({
  bundle: z.object({
    /** Gzipped first-load JavaScript per route, in bytes. */
    routes: z.object({
      default: count,
      /** Routes that legitimately carry more (a client editor, a form library). */
      overrides: z.record(z.string().startsWith("/"), count).default({}),
    }),
    /** Gzipped CSS a page downloads, in bytes. */
    css: count,
  }),
  queries: z.object({
    /** Database queries to render `/history`: the default view, and narrowed to one evaluator. */
    history: count,
    historyFiltered: count,
    /** Database queries to render `/questions`, with or without filters. */
    questionBank: count,
  }),
});

export type Budgets = z.infer<typeof budgetsSchema>;

export const BUDGETS_PATH = path.resolve(__dirname, "../../../perf/budgets.json");

export function loadBudgets(file: string = BUDGETS_PATH): Budgets {
  return budgetsSchema.parse(JSON.parse(readFileSync(file, "utf8")));
}
