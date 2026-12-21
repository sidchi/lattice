import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import type { Difficulty } from "@/generated/prisma/enums";
import { parseStoredExamples, type CodingExample, type StoredExample } from "@/lib/coding/examples";

/**
 * Question versions (roadmap item 17).
 *
 * The `Question` row is always the current version. When an edit changes what a candidate
 * sees or is graded on, the version being replaced is first copied into `QuestionRevision`
 * and `Question.version` goes up by one, all in one transaction. An answer remembers the
 * version it was asked (`Answer.questionVersion`), so editing a question never rewrites the
 * prompt, examples or time box behind an answer that already exists.
 *
 * Only the superseded versions are stored. A question nobody has edited has no revision rows,
 * which is also why adding versioning needed no backfill.
 */

type Db = PrismaClient | Prisma.TransactionClient;

/**
 * The part of a question that versions. Category is not here: it selects the grading rubric
 * and the history and review groupings, so it cannot change after a question exists (see
 * `CategoryChangeError`). Company tags are not here either: they are filter metadata, not
 * something a candidate answers.
 */
export type VersionedContent = {
  title: string;
  prompt: string;
  difficulty: Difficulty;
  timeLimitSec: number;
  functionName: string | null;
  examples: CodingExample[];
};

/** The same content with examples as stored (JSON text), which is what rows hold. */
export type StoredContent = Omit<VersionedContent, "examples"> & { examples: StoredExample[] };

/** JSON text with object keys sorted, so equal values compare equal whatever their key order. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * True when the two contents would show a candidate, and grade, the same question. Example
 * values are compared as values (the runner uses deep equality), so reordering the keys of an
 * object in an example is not a new version.
 */
export function contentEquals(a: VersionedContent, b: VersionedContent): boolean {
  return (
    a.title === b.title &&
    a.prompt === b.prompt &&
    a.difficulty === b.difficulty &&
    a.timeLimitSec === b.timeLimitSec &&
    (a.functionName ?? null) === (b.functionName ?? null) &&
    a.examples.length === b.examples.length &&
    a.examples.every((example, index) => {
      const other = b.examples[index]!;
      return (
        example.name === other.name &&
        canonicalJson(example.args) === canonicalJson(other.args) &&
        canonicalJson(example.expected) === canonicalJson(other.expected)
      );
    })
  );
}

export const contentSelect = {
  title: true,
  prompt: true,
  difficulty: true,
  timeLimitSec: true,
  functionName: true,
  examples: {
    orderBy: { position: "asc" },
    select: { name: true, args: true, expected: true },
  },
} satisfies Prisma.QuestionSelect;

type QuestionContentRow = Prisma.QuestionGetPayload<{ select: typeof contentSelect }>;

/** Row from the `Question` table (with its examples) to {@link VersionedContent}. */
export function contentFromRow(row: QuestionContentRow): VersionedContent {
  return {
    title: row.title,
    prompt: row.prompt,
    difficulty: row.difficulty,
    timeLimitSec: row.timeLimitSec,
    functionName: row.functionName,
    examples: parseStoredExamples(row.examples),
  };
}

/**
 * Thrown when a write finds the question is no longer at the version it was based on: someone
 * else changed it first. The transaction that threw it has written nothing that survives.
 */
export class VersionConflictError extends Error {
  constructor(readonly slug: string) {
    super(`question "${slug}" was changed by someone else; reload it and try again`);
    this.name = "VersionConflictError";
  }
}

/**
 * Snapshots a question's content as a revision of `version`, the version the content was read
 * at. Takes the row the caller already read rather than reading again: under `READ COMMITTED`
 * (Postgres) a second read inside the transaction can see a newer version than the one the
 * decision to edit was made on, and would archive the wrong one.
 */
export async function archiveVersion(
  tx: Db,
  questionId: string,
  version: number,
  content: QuestionContentRow,
): Promise<void> {
  await tx.questionRevision.create({
    data: {
      questionId,
      version,
      title: content.title,
      prompt: content.prompt,
      difficulty: content.difficulty,
      timeLimitSec: content.timeLimitSec,
      functionName: content.functionName,
      examples: JSON.stringify(content.examples),
    },
  });
}

/** What the current question row looks like to a reader that may be pinned to an older version. */
export type PinnableQuestion = StoredContent & { version: number };

/**
 * Replaces each answer's question content with the version the answer was asked.
 *
 * Takes answers whose `question` was read live (with `version` and examples as stored) and
 * returns the same shape with older versions swapped in. Answers on the current version cost
 * nothing; the rest are resolved with one query for all of them. A pinned version that has
 * no revision (it cannot happen through this code, but rows can be edited by hand) falls
 * back to the live content rather than failing the page.
 */
export async function pinQuestions<
  Q extends PinnableQuestion,
  A extends { questionId: string; questionVersion: number; question: Q },
>(db: Db, answers: readonly A[]): Promise<A[]> {
  const stale = answers.filter((answer) => answer.questionVersion !== answer.question.version);
  if (stale.length === 0) return [...answers];

  const revisions = await db.questionRevision.findMany({
    where: {
      OR: stale.map((answer) => ({
        questionId: answer.questionId,
        version: answer.questionVersion,
      })),
    },
  });
  const byKey = new Map(
    revisions.map((revision) => [`${revision.questionId}:${revision.version}`, revision]),
  );

  return answers.map((answer) => {
    const revision = byKey.get(`${answer.questionId}:${answer.questionVersion}`);
    if (answer.questionVersion === answer.question.version || !revision) return answer;
    return {
      ...answer,
      question: {
        ...answer.question,
        version: revision.version,
        title: revision.title,
        prompt: revision.prompt,
        difficulty: revision.difficulty,
        timeLimitSec: revision.timeLimitSec,
        functionName: revision.functionName,
        examples: parseRevisionExamples(revision.examples),
      },
    };
  });
}

function parseRevisionExamples(text: string): StoredExample[] {
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? (parsed as StoredExample[]) : [];
  } catch {
    return [];
  }
}

/** Versions of a question, newest first: the current one, then every superseded one. */
export type VersionSummary = {
  version: number;
  title: string;
  current: boolean;
  /** When the version stopped being current; `null` for the current one. */
  supersededAt: Date | null;
  /** Answers recorded against this version. */
  answers: number;
};

export async function listVersions(db: Db, questionId: string): Promise<VersionSummary[]> {
  const [question, revisions, counts] = await Promise.all([
    db.question.findUniqueOrThrow({
      where: { id: questionId },
      select: { version: true, title: true },
    }),
    db.questionRevision.findMany({
      where: { questionId },
      select: { version: true, title: true, supersededAt: true },
    }),
    db.answer.groupBy({
      by: ["questionVersion"],
      where: { questionId },
      _count: { _all: true },
    }),
  ]);
  const answers = new Map(counts.map((row) => [row.questionVersion, row._count._all]));
  return [
    { version: question.version, title: question.title, current: true, supersededAt: null },
    ...revisions.map((revision) => ({ ...revision, current: false })),
  ]
    .map((row) => ({ ...row, answers: answers.get(row.version) ?? 0 }))
    .sort((a, b) => b.version - a.version);
}
