// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { getCurrentUser } from "@/auth";
import { ACCOUNT_EXPORT_FORMAT } from "@/lib/account/export";
import { getPrisma } from "@/lib/db";
import { seedQuestionBank } from "@/lib/seed/seed";
import { createPopulatedUser, type PopulatedUser } from "@/test/account";
import { createTestDatabase, type TestDatabase } from "@/test/db";

import { GET } from "./route";

vi.mock("@/auth", () => ({ getCurrentUser: vi.fn() }));
vi.mock(import("@/lib/db"), async (importOriginal) => ({
  ...(await importOriginal()),
  getPrisma: vi.fn(),
}));

let db: TestDatabase;
let ada: PopulatedUser;
let ben: PopulatedUser;

beforeAll(async () => {
  db = await createTestDatabase();
  await seedQuestionBank(db.prisma);
  ada = await createPopulatedUser(db.prisma, "ada@example.com");
  ben = await createPopulatedUser(db.prisma, "ben@example.com");
});

afterAll(async () => {
  await db.dispose();
});

beforeEach(() => {
  vi.mocked(getPrisma).mockReturnValue(db.prisma);
});

const signedInAs = (id: string, email: string) =>
  vi.mocked(getCurrentUser).mockResolvedValue({
    id,
    email,
    name: null,
    image: null,
    demoExpiresAt: null,
  });

const get = () => GET(new Request("http://localhost:3000/account/export"));

describe("GET /account/export", () => {
  it("downloads the caller's data as an uncached JSON attachment", async () => {
    signedInAs(ada.id, "ada@example.com");

    const response = await get();

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/^application\/json/);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("content-disposition")).toMatch(
      /^attachment; filename="lattice-account-\d{4}-\d{2}-\d{2}\.json"$/,
    );
    expect(response.headers.get("x-request-id")).toBeTruthy();
    const body = JSON.parse(await response.text());
    expect(body).toMatchObject({
      format: ACCOUNT_EXPORT_FORMAT,
      account: { email: "ada@example.com" },
    });
    expect(body.practiceSessions).toHaveLength(2);
  });

  it("never includes another user's data", async () => {
    signedInAs(ada.id, "ada@example.com");

    const text = await (await get()).text();

    expect(text).not.toContain("ben@example.com");
    for (const id of ben.sessionIds) expect(text).not.toContain(id);
  });

  it("answers 401 with no data to a signed-out visitor", async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(null);

    const response = await get();

    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ error: "unauthorized" });
  });

  it("answers 401 for a session whose user no longer exists", async () => {
    signedInAs("deleted-user", "gone@example.com");

    expect((await get()).status).toBe(401);
  });
});
