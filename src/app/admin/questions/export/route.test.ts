// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { getCurrentUser } from "@/auth";
import { getPrisma } from "@/lib/db";
import { seedQuestionBank } from "@/lib/seed/seed";
import { createTestDatabase, type TestDatabase } from "@/test/db";

import { GET } from "./route";

vi.mock("@/auth", () => ({ getCurrentUser: vi.fn() }));
vi.mock(import("@/lib/db"), async (importOriginal) => ({
  ...(await importOriginal()),
  getPrisma: vi.fn(),
}));

let db: TestDatabase;
let adminId: string;
let userId: string;

beforeAll(async () => {
  db = await createTestDatabase();
  await seedQuestionBank(db.prisma);
  adminId = (await db.prisma.user.create({ data: { email: "root@example.com", role: "ADMIN" } }))
    .id;
  userId = (await db.prisma.user.create({ data: { email: "ada@example.com" } })).id;
});

afterAll(async () => {
  await db.dispose();
});

beforeEach(() => {
  vi.mocked(getPrisma).mockReturnValue(db.prisma);
});

const asUser = (id: string) =>
  vi.mocked(getCurrentUser).mockResolvedValue({
    id,
    email: "x@example.com",
    name: null,
    image: null,
    demoExpiresAt: null,
  });

describe("GET /admin/questions/export", () => {
  it("downloads the bank as an uncached JSON attachment for an admin", async () => {
    asUser(adminId);

    const response = await GET();

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/^application\/json/);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-disposition")).toMatch(
      /^attachment; filename="lattice-questions-\d{4}-\d{2}-\d{2}\.json"$/,
    );
    const body = JSON.parse(await response.text());
    expect(body).toMatchObject({ format: "lattice-question-bank", formatVersion: 1 });
    expect(body.questions.length).toBeGreaterThan(40);
  });

  it("answers 404, with no data, to a regular user", async () => {
    asUser(userId);

    const response = await GET();

    expect(response.status).toBe(404);
    expect(await response.text()).toBe("Not found");
  });

  it("answers 404 to a signed-out visitor, and to a demo account marked admin", async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(null);
    expect((await GET()).status).toBe(404);

    const demo = await db.prisma.user.create({
      data: { email: "demo-9@demo.invalid", role: "ADMIN", demoExpiresAt: new Date("2030-01-01") },
    });
    asUser(demo.id);
    expect((await GET()).status).toBe(404);
  });
});
