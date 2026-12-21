import { z } from "zod";

import type { PrismaClient } from "@/generated/prisma/client";
import { parseStoredExamples } from "@/lib/coding/examples";
import {
  companySeedSchema,
  SeedDataError,
  validateSeedData,
  type CompanySeed,
  type QuestionSeed,
} from "@/lib/seed/schema";
import { CategoryChangeError, writeQuestionBank, type QuestionOutcome } from "@/lib/seed/seed";

import { VersionConflictError } from "./versions";

/**
 * JSON export and import of the question bank (roadmap item 17).
 *
 * The file is the seed data's shape (`companies` and `questions`, see src/lib/seed/schema.ts)
 * inside a small envelope that names the format and its version. Because import runs the very
 * same validation and the same writer as the seed, an export can be imported anywhere and an
 * import is idempotent: importing the same file twice changes nothing the second time.
 *
 * The file carries content only: no ids, versions or timestamps. Versions are a property of
 * one database's history, so importing a question that differs from the stored one creates
 * the next version *there*; it never copies a version number from elsewhere.
 */

export const EXPORT_FORMAT = "lattice-question-bank";
export const EXPORT_VERSION = 1;

/**
 * Largest import accepted, in bytes. The seed bank is under 100 KB. The preview step posts the
 * file back with the apply request, so this must fit twice under the server-action body limit
 * (`serverActions.bodySizeLimit` in next.config.ts).
 */
export const MAX_IMPORT_BYTES = 1024 * 1024;
export const MAX_IMPORT_QUESTIONS = 500;

export type QuestionBankDocument = {
  format: typeof EXPORT_FORMAT;
  formatVersion: typeof EXPORT_VERSION;
  exportedAt: string;
  companies: CompanySeed[];
  questions: QuestionSeed[];
};

/** The current bank as a document: every company, and every question at its current version. */
export async function exportQuestionBank(
  prisma: PrismaClient,
  { now = new Date() }: { now?: Date } = {},
): Promise<QuestionBankDocument> {
  const [companies, questions] = await Promise.all([
    prisma.company.findMany({ select: { slug: true, name: true }, orderBy: { slug: "asc" } }),
    prisma.question.findMany({
      orderBy: { slug: "asc" },
      select: {
        slug: true,
        title: true,
        prompt: true,
        category: true,
        difficulty: true,
        timeLimitSec: true,
        functionName: true,
        companies: { select: { company: { select: { slug: true } } } },
        examples: {
          orderBy: { position: "asc" },
          select: { name: true, args: true, expected: true },
        },
      },
    }),
  ]);

  return {
    format: EXPORT_FORMAT,
    formatVersion: EXPORT_VERSION,
    exportedAt: now.toISOString(),
    companies,
    questions: questions.map(({ companies: tags, examples, functionName, ...question }) => {
      const parsed = parseStoredExamples(examples);
      return {
        ...question,
        companies: tags.map(({ company }) => company.slug).sort(),
        // Runnable questions only: both fields or neither, as the schema requires.
        ...(functionName && parsed.length > 0 && { functionName, examples: parsed }),
      };
    }),
  };
}

const envelopeSchema = z.object({
  format: z.literal(EXPORT_FORMAT, {
    errorMap: () => ({ message: `not a ${EXPORT_FORMAT} file` }),
  }),
  formatVersion: z
    .number()
    .int()
    .max(
      EXPORT_VERSION,
      `written by a newer version of Lattice (format ${EXPORT_VERSION} is supported)`,
    ),
  companies: z.array(z.unknown()).default([]),
  questions: z
    .array(z.unknown())
    .max(MAX_IMPORT_QUESTIONS, `at most ${MAX_IMPORT_QUESTIONS} questions per file`),
});

export type ImportedQuestion = {
  slug: string;
  title: string;
  outcome: QuestionOutcome;
  /** The version the question is at after the import (what it would be, in a preview). */
  version: number;
};

export type ImportReport = {
  /** True when the import was written; false for a preview that changed nothing. */
  applied: boolean;
  questions: ImportedQuestion[];
  counts: Record<QuestionOutcome, number>;
  companiesCreated: number;
  companiesRenamed: number;
};

export type ImportResult = { ok: true; report: ImportReport } | { ok: false; issues: string[] };

/** Thrown to roll a preview back after the real writer has run, so preview equals apply. */
class PreviewRollback extends Error {
  constructor(readonly report: ImportReport) {
    super("preview");
  }
}

/** Parses and validates import text without touching the database beyond reading companies. */
async function parseImport(
  prisma: PrismaClient,
  text: string,
): Promise<
  | { ok: true; companies: CompanySeed[]; questions: QuestionSeed[] }
  | { ok: false; issues: string[] }
> {
  if (Buffer.byteLength(text, "utf8") > MAX_IMPORT_BYTES) {
    return { ok: false, issues: [`file is larger than ${MAX_IMPORT_BYTES / 1024 / 1024} MB`] };
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, issues: ["file is not valid JSON"] };
  }

  const envelope = envelopeSchema.safeParse(json);
  if (!envelope.success) {
    return {
      ok: false,
      issues: envelope.error.issues.map((i) => `${i.path.join(".") || "file"}: ${i.message}`),
    };
  }

  // Tags may name companies the file does not list, as long as the database has them.
  // Companies in the file win on a slug clash (that is how a rename is expressed).
  const inFile = envelope.data.companies;
  const fileSlugs = new Set(
    inFile.flatMap((company) => {
      const parsed = companySeedSchema.safeParse(company);
      return parsed.success ? [parsed.data.slug] : [];
    }),
  );
  const known = (await prisma.company.findMany({ select: { slug: true, name: true } })).filter(
    (company) => !fileSlugs.has(company.slug),
  );

  try {
    const valid = validateSeedData({
      companies: [...(inFile as CompanySeed[]), ...known],
      questions: envelope.data.questions as QuestionSeed[],
    });
    return { ok: true, companies: [...valid.companies], questions: [...valid.questions] };
  } catch (error) {
    if (error instanceof SeedDataError) return { ok: false, issues: [...error.issues] };
    throw error;
  }
}

/**
 * Validates an export file and, when `apply` is true, writes it. With `apply: false` it runs
 * the real writer inside a transaction and rolls it back, so the preview reports exactly what
 * applying would do (which questions are new, which get a new version, which are untouched)
 * with no second implementation to drift from the first. Everything is all-or-nothing.
 */
export async function importQuestionBank(
  prisma: PrismaClient,
  text: string,
  { apply }: { apply: boolean },
): Promise<ImportResult> {
  const parsed = await parseImport(prisma, text);
  if (!parsed.ok) return parsed;
  const { companies, questions } = parsed;

  const existingCompanies = new Map(
    (await prisma.company.findMany({ select: { slug: true, name: true } })).map((c) => [
      c.slug,
      c.name,
    ]),
  );
  const companiesCreated = companies.filter((c) => !existingCompanies.has(c.slug)).length;
  const companiesRenamed = companies.filter(
    (c) => existingCompanies.has(c.slug) && existingCompanies.get(c.slug) !== c.name,
  ).length;

  try {
    const report = await prisma.$transaction(async (tx) => {
      const { outcomes } = await writeQuestionBank(tx, { companies, questions });
      const versions = new Map(
        (
          await tx.question.findMany({
            where: { slug: { in: questions.map((q) => q.slug) } },
            select: { slug: true, version: true },
          })
        ).map((row) => [row.slug, row.version]),
      );
      const imported: ImportedQuestion[] = questions.map((question) => ({
        slug: question.slug,
        title: question.title,
        outcome: outcomes.get(question.slug)!,
        version: versions.get(question.slug)!,
      }));
      const result: ImportReport = {
        applied: apply,
        questions: imported,
        counts: {
          created: imported.filter((q) => q.outcome === "created").length,
          updated: imported.filter((q) => q.outcome === "updated").length,
          unchanged: imported.filter((q) => q.outcome === "unchanged").length,
        },
        companiesCreated,
        companiesRenamed,
      };
      if (!apply) throw new PreviewRollback(result);
      return result;
    });
    return { ok: true, report };
  } catch (error) {
    if (error instanceof PreviewRollback) return { ok: true, report: error.report };
    if (error instanceof CategoryChangeError) return { ok: false, issues: [error.message] };
    if (error instanceof VersionConflictError) return { ok: false, issues: [error.message] };
    throw error;
  }
}
