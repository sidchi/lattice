import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import {
  validateSeedData,
  SeedDataError,
  type CompanySeed,
  type QuestionSeed,
} from "@/lib/seed/schema";
import { CategoryChangeError, writeQuestionBank, type QuestionOutcome } from "@/lib/seed/seed";

import { VersionConflictError } from "./versions";

/**
 * Question authoring (roadmap item 17): create and edit single questions for admins.
 *
 * Input is validated by the same rules as the seed data and the JSON import
 * (`validateSeedData`), so a question that can be authored here can be exported and imported
 * elsewhere unchanged, and the other way round. Writes go through the same function the seed
 * uses, so versioning has one implementation: an edit that changes what a candidate sees
 * archives the old version and bumps `Question.version`; an edit that only changes company
 * tags does not.
 */

export type AuthoringError =
  /** The input broke a validation rule; `issues` says which, in plain words. */
  | { error: "invalid"; issues: string[] }
  | { error: "slug_taken" }
  | { error: "not_found" }
  /** Someone else saved a newer version since the editor opened this one. */
  | { error: "conflict"; currentVersion: number };

export type AuthoringResult<T> = ({ ok: true } & T) | ({ ok: false } & AuthoringError);

export type SavedQuestion = {
  slug: string;
  version: number;
  /** `unchanged` when the save made no difference a candidate could see (tags still synced). */
  outcome: QuestionOutcome;
};

/** Thrown inside a transaction to abandon it and report why. */
class Abort extends Error {
  constructor(readonly failure: AuthoringError) {
    super(failure.error);
  }
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

/** Validation messages without the `questions[0].` path prefix `validateSeedData` adds. */
function plainIssues(error: SeedDataError): string[] {
  return error.issues.map((issue) => issue.replace(/^questions\[0\]\./, ""));
}

/**
 * Validates one question against the whole bank's rules. Company tags are checked against the
 * companies that exist; this does not create companies.
 */
export async function validateQuestionInput(
  prisma: PrismaClient,
  input: unknown,
): Promise<
  { ok: true; question: QuestionSeed; companies: CompanySeed[] } | { ok: false; issues: string[] }
> {
  const companies = await prisma.company.findMany({
    select: { slug: true, name: true },
    orderBy: { slug: "asc" },
  });
  try {
    const valid = validateSeedData({ companies, questions: [input as QuestionSeed] });
    return { ok: true, question: valid.questions[0]!, companies: [...valid.companies] };
  } catch (error) {
    if (error instanceof SeedDataError) return { ok: false, issues: plainIssues(error) };
    throw error;
  }
}

async function save(
  prisma: PrismaClient,
  question: QuestionSeed,
  companies: CompanySeed[],
  {
    guard,
    expectedVersion,
  }: { guard: (tx: Prisma.TransactionClient) => Promise<void>; expectedVersion?: number },
): Promise<AuthoringResult<{ value: SavedQuestion }>> {
  try {
    const saved = await prisma.$transaction(async (tx) => {
      await guard(tx);
      const { outcomes } = await writeQuestionBank(
        tx,
        { companies, questions: [question] },
        expectedVersion === undefined
          ? {}
          : { expectedVersions: new Map([[question.slug, expectedVersion]]) },
      );
      const row = await tx.question.findUniqueOrThrow({
        where: { slug: question.slug },
        select: { version: true },
      });
      return { slug: question.slug, version: row.version, outcome: outcomes.get(question.slug)! };
    });
    return { ok: true, value: saved };
  } catch (error) {
    if (error instanceof Abort) return { ok: false, ...error.failure };
    if (error instanceof CategoryChangeError) {
      return {
        ok: false,
        error: "invalid",
        issues: ["category: cannot be changed after a question is created; create a new question"],
      };
    }
    // Two creates of one slug racing (the unique slug key), or an edit that lost a race to
    // another edit of the same version (the compare-and-set in writeQuestionBank, or, as a
    // second line of defence, the unique key on a revision's (questionId, version)).
    if (error instanceof VersionConflictError || isUniqueViolation(error)) {
      const row = await prisma.question.findUnique({
        where: { slug: question.slug },
        select: { version: true },
      });
      if (row && expectedVersion !== undefined) {
        return { ok: false, error: "conflict", currentVersion: row.version };
      }
      return { ok: false, error: "slug_taken" };
    }
    throw error;
  }
}

/** Creates a question at version 1. Fails with `slug_taken` if the slug is in use. */
export async function createQuestion(
  prisma: PrismaClient,
  input: unknown,
): Promise<AuthoringResult<{ value: SavedQuestion }>> {
  const checked = await validateQuestionInput(prisma, input);
  if (!checked.ok) return { ok: false, error: "invalid", issues: checked.issues };
  const { question, companies } = checked;

  return save(prisma, question, companies, {
    guard: async (tx) => {
      // writeQuestionBank would update an existing row; creating must not.
      const taken = await tx.question.findUnique({ where: { slug: question.slug } });
      if (taken) throw new Abort({ error: "slug_taken" });
    },
  });
}

/**
 * Edits the question `slug`. `expectedVersion` is the version the editor loaded: saving over
 * a newer one fails with `conflict` instead of silently discarding the other admin's change.
 * The slug is the question's identity and cannot be edited; neither can its category.
 */
export async function updateQuestion(
  prisma: PrismaClient,
  slug: string,
  expectedVersion: number,
  input: unknown,
): Promise<AuthoringResult<{ value: SavedQuestion }>> {
  const checked = await validateQuestionInput(prisma, input);
  if (!checked.ok) return { ok: false, error: "invalid", issues: checked.issues };
  const { question, companies } = checked;
  if (question.slug !== slug) {
    return { ok: false, error: "invalid", issues: ["slug: cannot be changed after creation"] };
  }

  return save(prisma, question, companies, {
    expectedVersion,
    guard: async (tx) => {
      // The authoritative version check is inside writeQuestionBank, on the row it updates;
      // this only tells "no such question" apart from "someone else changed it".
      const current = await tx.question.findUnique({ where: { slug }, select: { id: true } });
      if (!current) throw new Abort({ error: "not_found" });
    },
  });
}
