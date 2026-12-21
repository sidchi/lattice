import type { PrismaClient } from "@/generated/prisma/client";
import type { Difficulty, QuestionCategory } from "@/generated/prisma/enums";
import { parseStoredExamples, type CodingExample } from "@/lib/coding/examples";

import { contentSelect, listVersions, type VersionSummary } from "./versions";

/** Read models for the admin question pages (roadmap item 17). */

/** The most questions the admin list shows; the import accepts at most as many per file. */
export const ADMIN_LIST_LIMIT = 500;

export type AdminQuestionRow = {
  slug: string;
  title: string;
  category: QuestionCategory;
  difficulty: Difficulty;
  version: number;
  runnable: boolean;
  answers: number;
  updatedAt: Date;
};

export type AdminQuestionList = { rows: AdminQuestionRow[]; total: number };

export async function listAdminQuestions(prisma: PrismaClient): Promise<AdminQuestionList> {
  const [total, rows] = await Promise.all([
    prisma.question.count(),
    prisma.question.findMany({
      orderBy: [{ title: "asc" }, { slug: "asc" }],
      take: ADMIN_LIST_LIMIT,
      select: {
        slug: true,
        title: true,
        category: true,
        difficulty: true,
        version: true,
        functionName: true,
        updatedAt: true,
        _count: { select: { answers: true, examples: true } },
      },
    }),
  ]);
  return {
    total,
    rows: rows.map(({ _count, functionName, ...row }) => ({
      ...row,
      runnable: functionName !== null && _count.examples > 0,
      answers: _count.answers,
    })),
  };
}

export type EditableQuestion = {
  slug: string;
  title: string;
  prompt: string;
  category: QuestionCategory;
  difficulty: Difficulty;
  timeLimitSec: number;
  functionName: string | null;
  examples: CodingExample[];
  companies: string[];
  version: number;
  versions: VersionSummary[];
};

/** A question as the editor needs it, with its version history, or `null` for an unknown slug. */
export async function getEditableQuestion(
  prisma: PrismaClient,
  slug: string,
): Promise<EditableQuestion | null> {
  const row = await prisma.question.findUnique({
    where: { slug },
    select: {
      id: true,
      slug: true,
      category: true,
      version: true,
      ...contentSelect,
      companies: { select: { company: { select: { slug: true } } } },
    },
  });
  if (!row) return null;
  const { id, companies, examples, ...rest } = row;
  return {
    ...rest,
    examples: parseStoredExamples(examples),
    companies: companies.map(({ company }) => company.slug).sort(),
    versions: await listVersions(prisma, id),
  };
}

export async function listCompanies(
  prisma: PrismaClient,
): Promise<{ slug: string; name: string }[]> {
  return prisma.company.findMany({ select: { slug: true, name: true }, orderBy: { name: "asc" } });
}
