import { getRequestContext, runWithRequestContext } from "@/lib/observability/context";

/**
 * Runs `work` as one request and returns how many database queries it issued.
 *
 * Every client from `createPrismaClient` reports each statement to the per-request counter
 * that production uses for its request logs (src/lib/observability/database.ts), so the
 * number asserted in a test is the number a real request would log. Counts are exact only
 * for work awaited inside `work`.
 */
export async function countQueries<T>(
  work: () => Promise<T>,
): Promise<{ result: T; queries: number }> {
  return runWithRequestContext("query-count-test", async () => {
    const result = await work();
    return { result, queries: getRequestContext()!.queryCount };
  });
}
