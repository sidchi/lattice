// @vitest-environment node
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { demoEmail } from "@/lib/demo/accounts";
import { createTestDatabase, type TestDatabase } from "@/test/db";

vi.mock(import("@/lib/db"), async (importOriginal) => ({
  ...(await importOriginal()),
  getPrisma: vi.fn(),
}));

const secret = "c".repeat(32);
let db: TestDatabase;

beforeEach(async () => {
  db = await createTestDatabase();
});

afterEach(async () => {
  await db.dispose();
});

/** env.ts caches the parsed environment per process, so each test loads fresh modules. */
async function loadRoute(cronSecret: string) {
  vi.resetModules();
  vi.stubEnv("CRON_SECRET", cronSecret);
  const { getPrisma } = await import("@/lib/db");
  vi.mocked(getPrisma).mockReturnValue(db.prisma);
  return import("./route");
}

function request(authorization?: string) {
  const headers = authorization ? { authorization } : undefined;
  return new NextRequest("http://localhost:3000/api/cron/purge-demo-users", { headers });
}

describe("GET /api/cron/purge-demo-users", () => {
  it("purges expired demo accounts for Vercel Cron", async () => {
    const past = new Date(Date.now() - 1000);
    const future = new Date(Date.now() + 60_000);
    await db.prisma.user.createMany({
      data: [
        { email: demoEmail(), demoExpiresAt: past },
        { email: demoEmail(), demoExpiresAt: future },
        { email: "ada@example.com" },
      ],
    });
    const { GET } = await loadRoute(secret);

    const response = await GET(request(`Bearer ${secret}`));

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ purged: 1 });
    expect(await db.prisma.user.count()).toBe(2);
  });

  it("rejects requests without the cron secret and touches nothing", async () => {
    await db.prisma.user.create({ data: { email: demoEmail(), demoExpiresAt: new Date(0) } });
    const { GET } = await loadRoute(secret);

    expect((await GET(request())).status).toBe(401);
    expect((await GET(request("Bearer wrong"))).status).toBe(401);
    expect(await db.prisma.user.count()).toBe(1);
  });

  it("stays closed when CRON_SECRET is not configured", async () => {
    const { GET } = await loadRoute("");
    expect((await GET(request("Bearer "))).status).toBe(401);
  });
});
