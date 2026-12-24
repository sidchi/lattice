import { NextResponse } from "next/server";

import { getCurrentUser } from "@/auth";
import { exportAccountData } from "@/lib/account/export";
import { getPrisma } from "@/lib/db";
import { observeRoute } from "@/lib/observability/http";

// Reads the session and the database on every request.
export const dynamic = "force-dynamic";

/**
 * Downloads everything stored about the signed-in user as JSON (see src/lib/account/export.ts).
 * Only ever the caller's own data: the user id comes from the session, never from the URL.
 * `no-store` and `private` keep the file out of shared caches; it holds answer text and email.
 */
export const GET = observeRoute("/account/export", async () => {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401, headers: noStore });
  }

  const document = await exportAccountData(getPrisma(), user.id);
  if (!document) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401, headers: noStore });
  }

  const day = document.exportedAt.slice(0, 10);
  return new NextResponse(`${JSON.stringify(document, null, 2)}\n`, {
    headers: {
      ...noStore,
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="lattice-account-${day}.json"`,
    },
  });
});

const noStore = { "Cache-Control": "private, no-store" };
