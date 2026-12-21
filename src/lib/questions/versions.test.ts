// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { fingerprint } from "@/lib/coding/fingerprint";
import { runFeedbackJobs } from "@/lib/feedback/worker";
import { enqueueSessionFeedback } from "@/lib/feedback/jobs";
import { getSession, saveProgress, startSession, type Result } from "@/lib/practice/service";
import type { QuestionSeed } from "@/lib/seed/schema";
import { seedQuestionBank } from "@/lib/seed/seed";
import { createTestDatabase, type TestDatabase } from "@/test/db";
import { fixedEvaluator } from "@/test/feedback";

import { updateQuestion } from "./authoring";
import { contentEquals, listVersions, pinQuestions, type VersionedContent } from "./versions";

let db: TestDatabase;
let alice: string;

const original: QuestionSeed = {
  slug: "two-sum",
  title: "Two sum",
  prompt: "Return the indices of two numbers that add up to the target (original wording).",
  category: "CODING",
  difficulty: "EASY",
  companies: [],
  functionName: "twoSum",
  examples: [{ name: "basic", args: [[2, 7], 9], expected: [0, 1] }],
};

const revised = {
  ...original,
  prompt: "Return the indices, smaller first, of two numbers that sum to the target (revised).",
  examples: [
    { name: "basic", args: [[2, 7], 9], expected: [0, 1] },
    { name: "reversed", args: [[7, 2], 9], expected: [0, 1] },
  ],
};

beforeAll(async () => {
  db = await createTestDatabase();
  await seedQuestionBank(db.prisma, { companies: [], questions: [original] });
  alice = (await db.prisma.user.create({ data: { email: "alice@example.com" } })).id;
});

afterAll(async () => {
  await db.dispose();
});

function unwrap<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(`expected ok, got ${result.error}`);
  return result.value;
}

async function begin(now = new Date("2026-12-21T09:00:00Z")) {
  const { id } = unwrap(
    await startSession(db.prisma, alice, { mode: "question", question: "two-sum" }, { now }),
  );
  const [answer] = unwrap(await getSession(db.prisma, alice, id, { now })).answers;
  return { id, answerId: answer!.id, now };
}

describe("answers keep the question version they were asked", () => {
  it("pins a new answer to the current version and shows that version after an edit", async () => {
    const before = await begin();
    expect(before).toBeTruthy();

    const edit = await updateQuestion(db.prisma, "two-sum", 1, revised);
    expect(edit).toMatchObject({ ok: true, value: { version: 2 } });

    const [kept] = unwrap(
      await getSession(db.prisma, alice, before.id, { now: before.now }),
    ).answers;
    expect(kept).toMatchObject({
      questionVersion: 1,
      question: { version: 1, prompt: original.prompt },
    });
    expect(kept?.question.examples.map((example) => example.name)).toEqual(["basic"]);

    const after = await begin();
    const [fresh] = unwrap(
      await getSession(db.prisma, alice, after.id, { now: after.now }),
    ).answers;
    expect(fresh).toMatchObject({
      questionVersion: 2,
      question: { version: 2, prompt: revised.prompt },
    });
    expect(fresh?.question.examples).toHaveLength(2);
  });

  it("checks reported example runs against the examples of the version asked", async () => {
    const code = "const twoSum = () => [0, 1];";
    // An answer still on version 1, which has a single example named "basic".
    const session = await db.prisma.answer.findFirstOrThrow({
      where: { questionVersion: 1 },
      select: { id: true, sessionId: true, session: { select: { startedAt: true } } },
    });
    const now = session.session.startedAt;

    await saveProgress(
      db.prisma,
      alice,
      session.sessionId,
      [
        {
          answerId: session.id,
          content: code,
          timeSpentSec: 5,
          evidence: {
            codeFingerprint: fingerprint(code),
            status: "completed",
            results: [{ name: "basic", passed: true, actual: "[0,1]" }],
          },
        },
      ],
      { now },
    );

    const [answer] = unwrap(await getSession(db.prisma, alice, session.sessionId, { now })).answers;
    // Version 2 has two examples; a run of one would not match. It matched version 1's one.
    expect(answer?.evidence).toMatchObject({ total: 1, status: "completed" });
  });

  it("grades an answer against the prompt it was asked, not the edited one", async () => {
    const old = await db.prisma.answer.findFirstOrThrow({
      where: { questionVersion: 1 },
      select: { sessionId: true },
    });
    await db.prisma.practiceSession.update({
      where: { id: old.sessionId },
      data: { status: "SUBMITTED", submittedAt: new Date() },
    });
    const { evaluator, inputs } = fixedEvaluator();
    const now = new Date("2026-12-21T10:00:00Z");
    await enqueueSessionFeedback(db.prisma, alice, old.sessionId, { now });

    await runFeedbackJobs(db.prisma, {
      sessionId: old.sessionId,
      evaluatorFor: () => evaluator,
      clock: () => now,
      random: () => 0,
    });

    expect(inputs).toHaveLength(1);
    expect(inputs[0]?.question.prompt).toBe(original.prompt);
  });
});

describe("listVersions", () => {
  it("lists the current and superseded versions, newest first, with answer counts", async () => {
    const question = await db.prisma.question.findUniqueOrThrow({ where: { slug: "two-sum" } });

    const versions = await listVersions(db.prisma, question.id);

    expect(versions.map(({ version, current }) => ({ version, current }))).toEqual([
      { version: 2, current: true },
      { version: 1, current: false },
    ]);
    expect(versions[0]!.answers).toBe(1);
    expect(versions[1]!.answers).toBeGreaterThanOrEqual(1);
    expect(versions[0]!.supersededAt).toBeNull();
    expect(versions[1]!.supersededAt).toBeInstanceOf(Date);
  });
});

describe("pinQuestions", () => {
  const live = {
    version: 3,
    title: "Live",
    prompt: "Live prompt",
    difficulty: "EASY" as const,
    timeLimitSec: 60,
    functionName: null,
    examples: [],
  };

  it("does no query when every answer is on the current version", async () => {
    const findMany = vi.spyOn(db.prisma.questionRevision, "findMany");
    const answers = [{ questionId: "q", questionVersion: 3, question: live }];

    expect(await pinQuestions(db.prisma, answers)).toEqual(answers);
    expect(findMany).not.toHaveBeenCalled();
    findMany.mockRestore();
  });

  it("falls back to the live content when a pinned version has no revision", async () => {
    const answers = [{ questionId: "no-such-question", questionVersion: 1, question: live }];

    expect(await pinQuestions(db.prisma, answers)).toEqual(answers);
  });
});

describe("contentEquals", () => {
  const base: VersionedContent = {
    title: "T",
    prompt: "P",
    difficulty: "EASY",
    timeLimitSec: 60,
    functionName: "f",
    examples: [{ name: "a", args: [1], expected: { x: 1, y: 2 } }],
  };

  it("ignores key order inside example values", () => {
    const reordered = {
      ...base,
      examples: [{ name: "a", args: [1], expected: { y: 2, x: 1 } }],
    } satisfies VersionedContent;

    expect(contentEquals(base, reordered)).toBe(true);
    expect(contentEquals(base, structuredClone(base))).toBe(true);
  });

  it.each<[string, Partial<VersionedContent>]>([
    ["title", { title: "T2" }],
    ["prompt", { prompt: "P2" }],
    ["difficulty", { difficulty: "HARD" }],
    ["time limit", { timeLimitSec: 61 }],
    ["function name", { functionName: null }],
    ["example count", { examples: [] }],
    ["example expected", { examples: [{ name: "a", args: [1], expected: 3 }] }],
  ])("sees a different %s", (_label, change) => {
    expect(contentEquals(base, { ...base, ...change })).toBe(false);
  });
});
