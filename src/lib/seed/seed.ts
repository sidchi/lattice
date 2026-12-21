import type { Prisma, PrismaClient } from "@/generated/prisma/client";

import { serializeExample } from "@/lib/coding/examples";
import {
  archiveVersion,
  contentEquals,
  contentFromRow,
  contentSelect,
  VersionConflictError,
  type VersionedContent,
} from "@/lib/questions/versions";

import { companies, questions } from "./questions";
import { defaultTimeLimitSec, type SeedData, validateSeedData } from "./schema";

export type QuestionOutcome = "created" | "updated" | "unchanged";

export type SeedSummary = {
  companies: number;
  questionsCreated: number;
  /** Questions whose content changed, so each moved to a new version. */
  questionsUpdated: number;
  /** Questions already identical to the data (company tags are still synced). */
  questionsUnchanged: number;
};

export const defaultSeedData: SeedData = { companies, questions };

/**
 * A question already in the bank cannot change category: the category picks the grading
 * rubric and groups history and the review queue, so changing it would re-label past answers.
 */
export class CategoryChangeError extends Error {
  constructor(
    readonly slug: string,
    readonly from: string,
    readonly to: string,
  ) {
    super(`question "${slug}" is ${from} and cannot become ${to}: create a new question instead`);
    this.name = "CategoryChangeError";
  }
}

/** The content a validated seed question will store, with the time-limit default applied. */
export function seedContent(question: SeedData["questions"][number]): VersionedContent {
  return {
    title: question.title,
    prompt: question.prompt,
    difficulty: question.difficulty,
    timeLimitSec:
      question.timeLimitSec ?? defaultTimeLimitSec(question.category, question.difficulty),
    functionName: question.functionName ?? null,
    examples: question.examples ?? [],
  };
}

/**
 * Writes already-validated data inside `tx` and reports what happened to each question.
 * Shared by the seed script and the admin JSON import.
 *
 * A question whose content changed is archived and moves to its next version (see
 * src/lib/questions/versions.ts); one that is identical is left untouched, so re-running the
 * seed never creates versions or touches `updatedAt`. Company tags are metadata and are
 * always synced to the data.
 *
 * `expectedVersions` makes a write conditional on the versions the caller loaded (the admin
 * editor), and the update itself is compare-and-set on the version it read, so two writers
 * that race can never both succeed; the loser gets {@link VersionConflictError}.
 */
export async function writeQuestionBank(
  tx: Prisma.TransactionClient,
  valid: SeedData,
  { expectedVersions }: { expectedVersions?: ReadonlyMap<string, number> } = {},
): Promise<{ outcomes: Map<string, QuestionOutcome> }> {
  const companyIds = new Map<string, string>();
  for (const company of valid.companies) {
    const row = await tx.company.upsert({
      where: { slug: company.slug },
      create: company,
      update: { name: company.name },
      select: { id: true },
    });
    companyIds.set(company.slug, row.id);
  }

  const existing = new Map(
    (
      await tx.question.findMany({
        where: { slug: { in: valid.questions.map((q) => q.slug) } },
        select: { id: true, slug: true, category: true, version: true, ...contentSelect },
      })
    ).map((row) => [row.slug, row]),
  );

  const outcomes = new Map<string, QuestionOutcome>();

  for (const question of valid.questions) {
    const content = seedContent(question);
    const current = existing.get(question.slug);
    let id: string;

    if (!current) {
      const created = await tx.question.create({
        data: {
          slug: question.slug,
          category: question.category,
          ...columnsOf(content),
        },
        select: { id: true },
      });
      id = created.id;
      await replaceExamples(tx, id, content);
      outcomes.set(question.slug, "created");
    } else {
      id = current.id;
      if (current.category !== question.category) {
        throw new CategoryChangeError(question.slug, current.category, question.category);
      }
      const expected = expectedVersions?.get(question.slug);
      if (expected !== undefined && expected !== current.version) {
        throw new VersionConflictError(question.slug);
      }
      if (contentEquals(contentFromRow(current), content)) {
        outcomes.set(question.slug, "unchanged");
      } else {
        // Compare-and-set on the version this decision was made on. Under READ COMMITTED a
        // concurrent edit can commit between the read above and this write; matching on the
        // version makes the loser change nothing instead of overwriting (and re-archiving).
        const { count } = await tx.question.updateMany({
          where: { id, version: current.version },
          data: { ...columnsOf(content), version: { increment: 1 } },
        });
        if (count === 0) throw new VersionConflictError(question.slug);
        await archiveVersion(tx, id, current.version, current);
        await replaceExamples(tx, id, content);
        outcomes.set(question.slug, "updated");
      }
    }

    await tx.questionCompany.deleteMany({ where: { questionId: id } });
    if (question.companies.length > 0) {
      await tx.questionCompany.createMany({
        // validateSeedData guarantees every tag is a known company.
        data: question.companies.map((tag) => ({
          questionId: id,
          companyId: companyIds.get(tag)!,
        })),
      });
    }
  }

  return { outcomes };
}

/** The `Question` columns of a content: everything but the examples, which are their own rows. */
function columnsOf(content: VersionedContent) {
  const { title, prompt, difficulty, timeLimitSec, functionName } = content;
  return { title, prompt, difficulty, timeLimitSec, functionName };
}

async function replaceExamples(
  tx: Prisma.TransactionClient,
  questionId: string,
  content: VersionedContent,
): Promise<void> {
  await tx.codingExample.deleteMany({ where: { questionId } });
  if (content.examples.length === 0) return;
  await tx.codingExample.createMany({
    data: content.examples.map((example, position) => ({
      questionId,
      position,
      name: example.name,
      ...serializeExample(example),
    })),
  });
}

/**
 * Loads the question bank. Idempotent: companies and questions are upserted on their slugs,
 * so re-running after editing the seed data updates rows in place, and each question's
 * company tags and example tests are replaced with exactly the ones in the data. Content
 * changes are versioned (see {@link writeQuestionBank}).
 *
 * Questions that are no longer in the data are left alone on purpose: past answers
 * reference them (the FK is RESTRICT), and history should not vanish because a question
 * was retired from the bank.
 *
 * Runs in a single transaction, so a failure leaves the database as it was.
 */
export async function seedQuestionBank(
  prisma: PrismaClient,
  data: SeedData = defaultSeedData,
): Promise<SeedSummary> {
  const valid = validateSeedData(data);
  const { outcomes } = await prisma.$transaction((tx) => writeQuestionBank(tx, valid));
  const count = (outcome: QuestionOutcome) =>
    [...outcomes.values()].filter((value) => value === outcome).length;
  return {
    companies: valid.companies.length,
    questionsCreated: count("created"),
    questionsUpdated: count("updated"),
    questionsUnchanged: count("unchanged"),
  };
}
