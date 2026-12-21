import { NextResponse } from "next/server";

import { getCurrentUser } from "@/auth";
import { isAdminUser } from "@/lib/admin/roles";
import { getPrisma } from "@/lib/db";
import { exportQuestionBank } from "@/lib/questions/transfer";

// Reads the database and the session on every request.
export const dynamic = "force-dynamic";

/**
 * Downloads the whole question bank as JSON (see src/lib/questions/transfer.ts). Admins only;
 * everyone else gets a 404, the same as for the admin pages. Responses are never cached: the
 * file is the bank as of this request.
 */
export async function GET(): Promise<NextResponse> {
  const user = await getCurrentUser();
  const prisma = getPrisma();
  if (!user || !(await isAdminUser(prisma, user.id))) {
    return new NextResponse("Not found", { status: 404 });
  }

  const document = await exportQuestionBank(prisma);
  const day = document.exportedAt.slice(0, 10);
  return new NextResponse(`${JSON.stringify(document, null, 2)}\n`, {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="lattice-questions-${day}.json"`,
      "Cache-Control": "no-store",
    },
  });
}
