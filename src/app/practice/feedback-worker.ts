import { after } from "next/server";

import { getPrisma } from "@/lib/db";
import { getEvaluatorFor, getShadowFor } from "@/lib/feedback/factory";
import { runFeedbackJobs } from "@/lib/feedback/worker";
import { logger } from "@/lib/observability/logger";
import { MAX_QUESTIONS } from "@/lib/practice/limits";

/**
 * The Next.js side of the feedback worker (src/lib/feedback/worker.ts), kept out of `src/lib`
 * because it depends on the framework. Runs a session's due feedback jobs after the current response has been sent (Next.js
 * `after`, which Vercel keeps the function alive for). Called when feedback is requested and
 * whenever the review page or its progress poll sees pending jobs, so a retry whose backoff
 * has elapsed is picked up by the next look at the page. Workers are safe to run
 * concurrently, so a redundant kick costs one query and claims nothing.
 */
export function kickFeedbackWorker(sessionId: string): void {
  after(async () => {
    try {
      await runFeedbackJobs(getPrisma(), {
        sessionId,
        evaluatorFor: getEvaluatorFor,
        shadowFor: getShadowFor,
        maxJobs: MAX_QUESTIONS,
      });
    } catch (error) {
      // Nothing to report to: the response is gone. The jobs stay due for the next kick.
      logger.error("Feedback worker for session failed", { sessionId, error });
    }
  });
}
