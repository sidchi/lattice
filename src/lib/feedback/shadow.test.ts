// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { seedQuestionBank } from "@/lib/seed/seed";
import { createTestDatabase, type TestDatabase } from "@/test/db";
import { evaluationFor, fixedEvaluator } from "@/test/feedback";
import { createSession, DEFAULT_ANSWERS } from "@/test/sessions";

import { type AnswerEvaluator, EvaluationError } from "./evaluator";
import { enqueueSessionFeedback } from "./jobs";
import { isSampled, type Shadow } from "./shadow";
import { loadShadowRecords } from "./shadow-report";
import { runFeedbackJobs } from "./worker";

let db: TestDatabase;
let userId: string;

beforeAll(async () => {
  db = await createTestDatabase();
  await seedQuestionBank(db.prisma);
  userId = (await db.prisma.user.create({ data: { email: "ada@example.com" } })).id;
});

afterAll(async () => {
  await db.dispose();
});

beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await db.prisma.practiceSession.deleteMany();
});

const candidate = (score = 2, sampleRate = 1): Shadow => ({
  evaluator: { ...fixedEvaluator(score, "fake:model-2").evaluator, promptVersion: 2 },
  sampleRate,
});

async function queuedSession(answers = DEFAULT_ANSWERS, regenerate = false) {
  const session = await createSession(db.prisma, { owner: userId, answers });
  await enqueueSessionFeedback(db.prisma, userId, session.id, { regenerate });
  return session;
}

function run(sessionId: string, shadow: Shadow | null, live?: AnswerEvaluator) {
  const evaluator = live ?? fixedEvaluator(4).evaluator;
  return runFeedbackJobs(db.prisma, {
    sessionId,
    evaluatorFor: () => evaluator,
    shadowFor: () => shadow,
  });
}

const rows = () => db.prisma.shadowEvaluation.findMany({ include: { scores: true } });

describe("isSampled", () => {
  it("takes nothing at 0, everything at 1, and about the rate in between", () => {
    const ids = Array.from({ length: 2_000 }, (_, i) => `answer-${i}`);
    const share = (rate: number) =>
      ids.filter((id) => isSampled(id, candidate(2, rate))).length / ids.length;

    expect(share(0)).toBe(0);
    expect(share(1)).toBe(1);
    expect(share(0.2)).toBeGreaterThan(0.17);
    expect(share(0.2)).toBeLessThan(0.23);
  });

  it("decides the same way every time, and differently per candidate", () => {
    const ids = Array.from({ length: 200 }, (_, i) => `answer-${i}`);
    const pick = (promptVersion: number) =>
      ids.filter((id) =>
        isSampled(id, {
          evaluator: { ...fixedEvaluator().evaluator, promptVersion },
          sampleRate: 0.5,
        }),
      );

    expect(pick(1)).toEqual(pick(1));
    expect(pick(1)).not.toEqual(pick(2));
  });
});

describe("shadow evaluation in the worker", () => {
  it("records both sides' scores and leaves the user's feedback alone", async () => {
    const session = await queuedSession();

    const summary = await run(session.id, candidate(2));

    expect(summary).toMatchObject({ claimed: 3, succeeded: 3, retried: 0, dead: 0 });
    const feedback = await db.prisma.feedback.findMany();
    expect(feedback.map((f) => [f.evaluator, f.overallScore, f.promptVersion])).toEqual(
      Array.from({ length: 3 }, () => ["fake:model-1", 4, null]),
    );
    const shadows = await rows();
    expect(shadows).toHaveLength(3);
    for (const shadow of shadows) {
      expect(shadow).toMatchObject({
        liveEvaluator: "fake:model-1",
        candidateEvaluator: "fake:model-2",
        candidatePromptVersion: 2,
        errorKind: null,
      });
      expect(shadow.scores.length).toBeGreaterThan(0);
      expect(shadow.scores.every((s) => s.liveScore === 4 && s.candidateScore === 2)).toBe(true);
    }
    const records = await loadShadowRecords(db.prisma);
    expect(records.map((r) => r.category).sort()).toEqual([
      "BEHAVIORAL",
      "CODING",
      "SYSTEM_DESIGN",
    ]);
  });

  it("starts the candidate only after every live evaluation has been stored", async () => {
    const session = await queuedSession();
    const storedAtCall: number[] = [];
    const shadow: Shadow = {
      sampleRate: 1,
      evaluator: {
        id: "fake:model-2",
        evaluate: async (input) => {
          storedAtCall.push(await db.prisma.feedback.count());
          return evaluationFor(input.question.category);
        },
      },
    };

    await runFeedbackJobs(db.prisma, {
      sessionId: session.id,
      evaluatorFor: () => fixedEvaluator().evaluator,
      shadowFor: () => shadow,
      concurrency: 1,
    });

    expect(storedAtCall).toEqual([3, 3, 3]);
  });

  it("records a candidate failure by kind without failing the user's job", async () => {
    const session = await queuedSession();
    const broken: Shadow = {
      sampleRate: 1,
      evaluator: {
        id: "fake:model-2",
        evaluate: async () => {
          throw new EvaluationError("slow", "timeout");
        },
      },
    };

    const summary = await run(session.id, broken);

    expect(summary).toMatchObject({ succeeded: 3, retried: 0 });
    const shadows = await rows();
    expect(shadows.map((s) => s.errorKind)).toEqual(["timeout", "timeout", "timeout"]);
    expect(shadows.flatMap((s) => s.scores)).toEqual([]);
  });

  it("counts output that does not fit the rubric as a failure", async () => {
    const session = await queuedSession(DEFAULT_ANSWERS.slice(0, 1));

    await run(session.id, {
      sampleRate: 1,
      evaluator: { id: "fake:model-2", evaluate: async () => ({ summary: "?", scores: [] }) },
    });

    expect(await rows()).toMatchObject([{ errorKind: "invalid_output" }]);
  });

  it("replaces the row when feedback is regenerated", async () => {
    const session = await queuedSession();
    await run(session.id, candidate(2));
    await enqueueSessionFeedback(db.prisma, userId, session.id, { regenerate: true });

    await run(session.id, candidate(3), fixedEvaluator(5).evaluator);

    const shadows = await rows();
    expect(shadows).toHaveLength(3);
    expect(shadows[0]!.scores[0]).toMatchObject({ liveScore: 5, candidateScore: 3 });
  });

  it.each([
    ["there is no candidate", null],
    ["the answer is outside the sample", candidate(2, 0)],
  ])("does nothing when %s", async (_, shadow) => {
    const session = await queuedSession();

    await run(session.id, shadow);

    expect(await rows()).toEqual([]);
  });

  it("skips empty answers, which no model graded", async () => {
    const session = await queuedSession([{ question: "two-sum", content: "  " }]);
    const shadow = candidate();

    await run(session.id, shadow);

    expect(shadow.evaluator.evaluate).not.toHaveBeenCalled();
  });

  it("deletes shadow rows with the account's sessions", async () => {
    const session = await queuedSession();
    await run(session.id, candidate());

    await db.prisma.practiceSession.delete({ where: { id: session.id } });

    expect(await db.prisma.shadowEvaluation.count()).toBe(0);
    expect(await db.prisma.shadowScore.count()).toBe(0);
  });
});
