import { NextResponse } from "next/server";

import { isAuthorizedCronRequest } from "@/lib/cron/auth";
import { getPrisma } from "@/lib/db";
import { purgeExpiredDemoUsers } from "@/lib/demo/accounts";
import { getServerEnv } from "@/lib/env";
import { observeRoute } from "@/lib/observability/http";

// Never cache: every call must actually purge.
export const dynamic = "force-dynamic";

/**
 * Deletes expired demo accounts (and, by cascade, their sessions, answers and feedback).
 * Scheduled daily in vercel.json; Vercel Cron calls it with GET and the CRON_SECRET bearer
 * token. Safe to call at any time or more than once: it only ever removes what has expired.
 */
export const GET = observeRoute("/api/cron/purge-demo-users", async (req: Request) => {
  if (!isAuthorizedCronRequest(req.headers.get("authorization"), getServerEnv().CRON_SECRET)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const purged = await purgeExpiredDemoUsers(getPrisma(), new Date());
  return NextResponse.json({ purged }, { headers: { "Cache-Control": "no-store" } });
});
