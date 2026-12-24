// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { seedQuestionBank } from "@/lib/seed/seed";
import { createPopulatedUser, type PopulatedUser } from "@/test/account";
import { createTestDatabase, type TestDatabase } from "@/test/db";
import { createSession } from "@/test/sessions";

import { ACCOUNT_EXPORT_FORMAT, ACCOUNT_EXPORT_VERSION, exportAccountData } from "./export";

const NOW = new Date("2026-12-24T03:00:00.000Z");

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

describe("exportAccountData", () => {
  it("returns null for a user that does not exist", async () => {
    expect(await exportAccountData(db.prisma, "missing", { now: NOW })).toBeNull();
  });

  it("exports the profile, sessions, answers, feedback and review cards", async () => {
    const doc = (await exportAccountData(db.prisma, ada.id, { now: NOW }))!;

    expect(doc).toMatchObject({
      format: ACCOUNT_EXPORT_FORMAT,
      formatVersion: ACCOUNT_EXPORT_VERSION,
      exportedAt: NOW.toISOString(),
      account: { id: ada.id, email: "ada@example.com", role: "USER", demoExpiresAt: null },
    });
    expect(doc.practiceSessions.map((session) => session.id)).toEqual(ada.sessionIds);

    const [submitted, open] = doc.practiceSessions;
    expect(submitted).toMatchObject({ status: "SUBMITTED", timeLimitSec: 3_600 });
    expect(submitted!.answers.map((answer) => answer.question.slug)).toEqual([
      "design-rate-limiter",
      "tell-me-about-yourself",
      "two-sum",
    ]);
    expect(submitted!.answers[2]).toMatchObject({
      position: 2,
      content: "Hash map of value to index, one pass, O(n).",
      timeSpentSec: 300,
      runEvidence: null,
      question: { category: "CODING", version: 1 },
      feedback: {
        evaluator: "heuristic-v1",
        usage: { latencyMs: 12, modelCalls: 0, inputTokens: null, outputTokens: null },
        scores: [
          { dimension: "clarity", score: 3, comment: "ok" },
          { dimension: "depth", score: 4, comment: null },
        ],
      },
    });
    expect(open).toMatchObject({ status: "IN_PROGRESS", submittedAt: null });
    expect(open!.answers[0]!.feedback).toBeNull();

    expect(doc.reviewCards).toEqual([
      expect.objectContaining({
        question: { slug: "two-sum", title: expect.any(String) },
        ease: 2.5,
        intervalDays: 6,
        lastScore: 4,
      }),
    ]);
  });

  it("contains only the caller's data, and nothing operational", async () => {
    const doc = (await exportAccountData(db.prisma, ada.id, { now: NOW }))!;
    const text = JSON.stringify(doc);

    expect(text).not.toContain("ben@example.com");
    for (const id of [...ben.sessionIds, ...ben.answerIds]) expect(text).not.toContain(id);
    // Job error text and the rate-limit bucket are operational state, not the user's content.
    expect(text).not.toContain("operator-only");
    expect(text).not.toMatch(/lockedBy|refilledAt|tokens/);
    expect(doc.reviewCards).toHaveLength(1);
  });

  it("shows the question as it was asked, not as it reads now", async () => {
    const owner = await createPopulatedUser(db.prisma, "cy@example.com");
    const twoSum = await db.prisma.question.findUniqueOrThrow({ where: { slug: "two-sum" } });
    // Version 1 is archived and the live row moves to version 2 with a new title and prompt.
    await db.prisma.questionRevision.create({
      data: {
        questionId: twoSum.id,
        version: 1,
        title: twoSum.title,
        prompt: twoSum.prompt,
        difficulty: twoSum.difficulty,
        timeLimitSec: twoSum.timeLimitSec,
        functionName: twoSum.functionName,
        examples: "[]",
      },
    });
    await db.prisma.question.update({
      where: { id: twoSum.id },
      data: { version: 2, title: "Two Sum (reworded)", prompt: "A different prompt." },
    });
    // A later session is asked version 2.
    const later = await createSession(db.prisma, {
      owner: owner.id,
      submittedAt: new Date("2026-12-10T00:00:00.000Z"),
      answers: [{ question: "two-sum", content: "v2 answer" }],
    });
    await db.prisma.answer.updateMany({
      where: { sessionId: later.id },
      data: { questionVersion: 2 },
    });

    const doc = (await exportAccountData(db.prisma, owner.id, { now: NOW }))!;
    const asked = doc.practiceSessions.flatMap((session) => session.answers);
    const old = asked.find(
      (answer) => answer.content === "Hash map of value to index, one pass, O(n).",
    )!;
    const current = asked.find((answer) => answer.content === "v2 answer")!;

    expect(old.question).toMatchObject({ version: 1, title: twoSum.title, prompt: twoSum.prompt });
    expect(current.question).toMatchObject({
      version: 2,
      title: "Two Sum (reworded)",
      prompt: "A different prompt.",
    });
  });

  it("exports run evidence as parsed JSON, and keeps unparseable text rather than dropping it", async () => {
    const owner = await createPopulatedUser(db.prisma, "dee@example.com");
    const [first, second] = owner.answerIds;
    await db.prisma.answer.update({
      where: { id: first! },
      data: { runEvidence: JSON.stringify({ passed: 2, total: 3 }) },
    });
    await db.prisma.answer.update({ where: { id: second! }, data: { runEvidence: "{not json" } });

    const doc = (await exportAccountData(db.prisma, owner.id, { now: NOW }))!;
    const byContent = (content: string) =>
      doc.practiceSessions.flatMap((s) => s.answers).find((a) => a.content === content)!;

    expect(byContent("Token bucket in Redis, sharded by key.").runEvidence).toEqual({
      passed: 2,
      total: 3,
    });
    expect(byContent("I build payment systems.").runEvidence).toBe("{not json");
  });

  it("reads every session when there are more than one page of them", async () => {
    const owner = await db.prisma.user.create({ data: { email: "many@example.com" } });
    const total = 205;
    for (let i = 0; i < total; i++) {
      await createSession(db.prisma, {
        owner: owner.id,
        answers: [{ question: "two-sum", content: `answer ${i}` }],
        submittedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)),
      });
    }

    const doc = (await exportAccountData(db.prisma, owner.id, { now: NOW }))!;

    expect(doc.practiceSessions).toHaveLength(total);
    expect(new Set(doc.practiceSessions.map((s) => s.id)).size).toBe(total);
    expect(doc.practiceSessions[0]!.answers[0]!.content).toBe("answer 0");
    expect(doc.practiceSessions.at(-1)!.answers[0]!.content).toBe(`answer ${total - 1}`);
  }, 60_000);

  it("exports an account with no activity", async () => {
    const blank = await db.prisma.user.create({
      data: { email: "blank@example.com", demoExpiresAt: new Date("2027-01-01T00:00:00.000Z") },
    });
    const doc = (await exportAccountData(db.prisma, blank.id, { now: NOW }))!;
    expect(doc.practiceSessions).toEqual([]);
    expect(doc.reviewCards).toEqual([]);
    expect(doc.account.demoExpiresAt).toBe("2027-01-01T00:00:00.000Z");
  });
});
