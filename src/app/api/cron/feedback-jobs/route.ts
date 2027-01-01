import { NextResponse } from "next/server";

import { isAuthorizedCronRequest } from "@/lib/cron/auth";
import { getPrisma } from "@/lib/db";
import { getServerEnv } from "@/lib/env";
import { getEvaluatorFor, getShadowFor } from "@/lib/feedback/factory";
import { runFeedbackJobs } from "@/lib/feedback/worker";
import { observeRoute } from "@/lib/observability/http";
import { logger } from "@/lib/observability/logger";

// Never cache: every call must actually drain the queue.
export const dynamic = "force-dynamic";

/**
 * Sweeps the feedback queue: runs every due job (any user's) up to a per-run cap, and
 * dead-letters jobs whose worker died on their last attempt. Requests and the review page
 * already run their own session's jobs on demand, so this is the backstop for jobs nobody is
 * looking at, such as a retry scheduled after the user closed the tab. Scheduled in
 * vercel.json; Vercel Cron calls it with GET and the CRON_SECRET bearer token. Safe to call
 * at any time and concurrently with other workers.
 */
export const GET = observeRoute("/api/cron/feedback-jobs", async (req: Request) => {
  if (!isAuthorizedCronRequest(req.headers.get("authorization"), getServerEnv().CRON_SECRET)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const summary = await runFeedbackJobs(getPrisma(), {
    evaluatorFor: getEvaluatorFor,
    shadowFor: getShadowFor,
  });
  logger.child({ component: "cron" }).info("feedback sweep finished", { ...summary });
  return NextResponse.json(summary, { headers: { "Cache-Control": "no-store" } });
});
