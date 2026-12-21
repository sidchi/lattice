// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createPrismaUserStore } from "@/lib/auth/prisma-user-store";
import { createTestDatabase, type TestDatabase } from "@/test/db";

import { isAdminUser, parseAdminEmails, setUserRole } from "./roles";

describe("parseAdminEmails", () => {
  it("splits on commas and whitespace and normalizes case", () => {
    expect([...parseAdminEmails(" Ada@Example.com,bob@example.com  carol@example.com\n")]).toEqual([
      "ada@example.com",
      "bob@example.com",
      "carol@example.com",
    ]);
  });

  it("is empty when unset or blank", () => {
    expect(parseAdminEmails(undefined).size).toBe(0);
    expect(parseAdminEmails("  , ").size).toBe(0);
  });
});

describe("admin role", () => {
  let db: TestDatabase;

  beforeEach(async () => {
    db = await createTestDatabase();
  });

  afterEach(async () => {
    await db.dispose();
  });

  const user = (email: string, data: object = {}) =>
    db.prisma.user.create({ data: { email, ...data } });

  it("is not held by default", async () => {
    const ada = await user("ada@example.com");
    expect(await isAdminUser(db.prisma, ada.id)).toBe(false);
    expect(await isAdminUser(db.prisma, "no-such-user")).toBe(false);
  });

  it("is read from the database on every check, so a revoke applies at once", async () => {
    const ada = await user("ada@example.com");

    expect(await setUserRole(db.prisma, "ADA@example.com", "ADMIN")).toEqual({
      ok: true,
      changed: true,
    });
    expect(await isAdminUser(db.prisma, ada.id)).toBe(true);
    expect(await setUserRole(db.prisma, "ada@example.com", "USER")).toEqual({
      ok: true,
      changed: true,
    });
    expect(await isAdminUser(db.prisma, ada.id)).toBe(false);
  });

  it("reports a no-op, and does not invent users", async () => {
    await user("ada@example.com");

    expect(await setUserRole(db.prisma, "ada@example.com", "USER")).toEqual({
      ok: true,
      changed: false,
    });
    expect(await setUserRole(db.prisma, "ghost@example.com", "ADMIN")).toEqual({
      ok: false,
      error: "not_found",
    });
    expect(await db.prisma.user.count()).toBe(1);
  });

  it("never applies to a demo account, even one marked ADMIN", async () => {
    const demo = await user("demo-1@demo.invalid", {
      role: "ADMIN",
      demoExpiresAt: new Date("2030-01-01T00:00:00Z"),
    });

    expect(await isAdminUser(db.prisma, demo.id)).toBe(false);
    expect(await setUserRole(db.prisma, "demo-1@demo.invalid", "ADMIN")).toEqual({
      ok: false,
      error: "not_found",
    });
  });

  describe("promotion at sign-in", () => {
    const adminEmails = parseAdminEmails("ada@example.com");

    it("promotes a listed address on first sign-in and on later ones", async () => {
      const store = createPrismaUserStore(db.prisma, { adminEmails });
      const first = await store.upsertFromIdentity({ email: "Ada@Example.com", name: "Ada" });
      expect(await isAdminUser(db.prisma, first.id)).toBe(true);

      await setUserRole(db.prisma, "ada@example.com", "USER");
      await store.upsertFromIdentity({ email: "ada@example.com" });
      expect(await isAdminUser(db.prisma, first.id)).toBe(true);
    });

    it("leaves everyone else a regular user, and never demotes", async () => {
      const store = createPrismaUserStore(db.prisma, { adminEmails });
      const bob = await store.upsertFromIdentity({ email: "bob@example.com" });
      expect(await isAdminUser(db.prisma, bob.id)).toBe(false);

      await setUserRole(db.prisma, "bob@example.com", "ADMIN");
      await store.upsertFromIdentity({ email: "bob@example.com", name: "Bob" });
      expect(await isAdminUser(db.prisma, bob.id)).toBe(true);
    });

    it("has no admins when ADMIN_EMAILS is unset", async () => {
      const store = createPrismaUserStore(db.prisma);
      const ada = await store.upsertFromIdentity({ email: "ada@example.com" });
      expect(await isAdminUser(db.prisma, ada.id)).toBe(false);
    });
  });
});
