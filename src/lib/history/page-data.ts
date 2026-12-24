import type { PrismaClient } from "@/generated/prisma/client";
import { finalizeExpiredSessions } from "@/lib/practice/service";

import { parseHistoryParams } from "./paths";
import {
  getProgressSummary,
  listSessionHistory,
  type ProgressSummary,
  type SessionHistoryPage,
} from "./service";

export type HistoryPageData = {
  summary: ProgressSummary;
  history: SessionHistoryPage;
  /** The evaluator the view is narrowed to, if the request named one the user has. */
  evaluator: string | undefined;
};

/**
 * Everything the `/history` page reads, in one place so the page and the query-budget tests
 * (src/lib/perf/query-budgets.test.ts) exercise the same code path.
 *
 * The evaluator filter is validated against the user's own evaluators, so the unfiltered
 * summary is read first to learn them. When no evaluator is requested that summary is reused
 * as the page's summary rather than queried a second time. Lazy session expiry is applied
 * once up front instead of once per read.
 */
export async function loadHistoryPage(
  prisma: PrismaClient,
  userId: string,
  query: Record<string, string | string[] | undefined>,
  now: Date = new Date(),
): Promise<HistoryPageData> {
  await finalizeExpiredSessions(prisma, userId, { now });
  const read = { now, finalizeExpired: false };
  const unfiltered = await getProgressSummary(prisma, userId, read);
  const { page, evaluator } = parseHistoryParams(query, unfiltered.evaluators);
  const [summary, history] = await Promise.all([
    evaluator ? getProgressSummary(prisma, userId, { ...read, evaluator }) : unfiltered,
    listSessionHistory(prisma, userId, { ...read, page }),
  ]);
  return { summary, history, evaluator };
}
