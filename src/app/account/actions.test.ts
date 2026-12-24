// @vitest-environment node
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { requireUser } from "@/auth";
import { getPrisma } from "@/lib/db";
import { seedQuestionBank } from "@/lib/seed/seed";
import { createPopulatedUser, ownedRowCounts, type PopulatedUser } from "@/test/account";
import { createTestDatabase, type TestDatabase } from "@/test/db";

import { deleteAccountAction } from "./actions";

vi.mock("@/auth", () => ({ requireUser: vi.fn() }));
vi.mock(import("@/lib/db"), async (importOriginal) => ({
  ...(await importOriginal()),
  getPrisma: vi.fn(),
}));
vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn(async () => new Headers()) }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  }),
}));

let db: TestDatabase;
let ada: PopulatedUser;
let ben: PopulatedUser;
const deleted = vi.fn();

const idle = { error: null };
const confirm = (phrase: string) => {
  const form = new FormData();
  form.set("confirmation", phrase);
  return form;
};

beforeEach(async () => {
  db = await createTestDatabase();
  await seedQuestionBank(db.prisma);
  ada = await createPopulatedUser(db.prisma, "ada@example.com");
  ben = await createPopulatedUser(db.prisma, "ben@example.com");
  vi.mocked(getPrisma).mockReturnValue(db.prisma);
  vi.mocked(requireUser).mockResolvedValue({
    id: ada.id,
    email: "ada@example.com",
    name: null,
    image: null,
    demoExpiresAt: null,
  });
  deleted.mockClear();
  vi.mocked(cookies).mockResolvedValue({
    getAll: () => [
      { name: "next-auth.session-token" },
      { name: "next-auth.csrf-token" },
      { name: "theme" },
    ],
    delete: deleted,
  } as unknown as Awaited<ReturnType<typeof cookies>>);
});

afterEach(async () => {
  await db.dispose();
});

describe("deleteAccountAction", () => {
  it("deletes the caller's account, signs the browser out and redirects to the confirmation", async () => {
    await expect(deleteAccountAction(idle, confirm("delete my account"))).rejects.toThrow(
      "NEXT_REDIRECT:/account-deleted",
    );

    expect(redirect).toHaveBeenCalledWith("/account-deleted");
    expect(await db.prisma.user.findUnique({ where: { id: ada.id } })).toBeNull();
    expect(await db.prisma.practiceSession.count({ where: { userId: ada.id } })).toBe(0);
    expect(deleted).toHaveBeenCalledTimes(1);
    expect(deleted).toHaveBeenCalledWith("next-auth.session-token");
  });

  it("only ever touches the caller: another user's data is intact", async () => {
    const before = await ownedRowCounts(db.prisma);

    await expect(deleteAccountAction(idle, confirm("Delete my account"))).rejects.toThrow(
      "NEXT_REDIRECT",
    );

    const after = await ownedRowCounts(db.prisma);
    expect(after.users).toBe(before.users - 1);
    expect(after.sessions).toBe(before.sessions - ada.sessionIds.length);
    expect(await db.prisma.practiceSession.count({ where: { userId: ben.id } })).toBe(2);
  });

  it.each(["", "delete", "delete my account now", "yes"])(
    "refuses, and deletes nothing, when the confirmation is %j",
    async (typed) => {
      const before = await ownedRowCounts(db.prisma);

      const state = await deleteAccountAction(idle, confirm(typed));

      expect(state.error).toMatch(/confirmation phrase/);
      expect(await ownedRowCounts(db.prisma)).toEqual(before);
      expect(redirect).not.toHaveBeenCalled();
      expect(deleted).not.toHaveBeenCalled();
    },
  );

  it("refuses when the confirmation field is missing altogether", async () => {
    const state = await deleteAccountAction(idle, new FormData());
    expect(state.error).toMatch(/confirmation phrase/);
    expect(await db.prisma.user.count({ where: { id: ada.id } })).toBe(1);
  });

  it("ignores any user id in the form: the target is the session's user", async () => {
    const form = confirm("delete my account");
    form.set("userId", ben.id);

    await expect(deleteAccountAction(idle, form)).rejects.toThrow("NEXT_REDIRECT");

    expect(await db.prisma.user.count({ where: { id: ben.id } })).toBe(1);
    expect(await db.prisma.user.count({ where: { id: ada.id } })).toBe(0);
  });

  it("still signs out and redirects when the account was already deleted (double submit)", async () => {
    await expect(deleteAccountAction(idle, confirm("delete my account"))).rejects.toThrow(
      "NEXT_REDIRECT",
    );
    await expect(deleteAccountAction(idle, confirm("delete my account"))).rejects.toThrow(
      "NEXT_REDIRECT:/account-deleted",
    );
  });

  it("does nothing for a signed-out caller: requireUser redirects before anything is read", async () => {
    vi.mocked(requireUser).mockRejectedValue(new Error("NEXT_REDIRECT:/signin"));
    const before = await ownedRowCounts(db.prisma);

    await expect(deleteAccountAction(idle, confirm("delete my account"))).rejects.toThrow(
      "NEXT_REDIRECT:/signin",
    );

    expect(await ownedRowCounts(db.prisma)).toEqual(before);
  });
});
