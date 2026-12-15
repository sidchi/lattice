import { NextResponse } from "next/server";

import { getCurrentUser } from "@/auth";
import { getPrisma } from "@/lib/db";
import { getFeedbackProgress } from "@/lib/feedback/jobs";
import { kickFeedbackWorker } from "@/app/practice/feedback-worker";
import { observeRoute } from "@/lib/observability/http";
import { sessionIdSchema } from "@/lib/practice/schemas";

// Progress changes from one poll to the next; never cache it.
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * Feedback progress for one of the signed-in user's sessions, polled by the review page while
 * jobs are pending. Another user's session is a 404, like the page. While anything is
 * pending, each poll also kicks the session's worker after responding, so a retry whose
 * backoff has elapsed runs without waiting for the cron sweep. That cannot cost extra model
 * calls: workers only run jobs that are due, and each job has a fixed number of attempts.
 */
export const GET = observeRoute(
  "/practice/[id]/feedback",
  async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
    const user = await getCurrentUser();
    if (!user)
      return NextResponse.json({ error: "unauthorized" }, { status: 401, headers: NO_STORE });

    const id = sessionIdSchema.safeParse((await params).id);
    const progress = id.success ? await getFeedbackProgress(getPrisma(), user.id, id.data) : null;
    if (!id.success || !progress) {
      return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
    }

    if (progress.pending > 0) kickFeedbackWorker(id.data);
    return NextResponse.json(progress, { headers: NO_STORE });
  },
);
