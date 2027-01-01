import type { PrismaClient } from "@/generated/prisma/client";
import type { Difficulty, QuestionCategory } from "@/generated/prisma/enums";
import { contentSelect, pinQuestions } from "@/lib/questions/versions";

/**
 * Export of everything Lattice stores about one user (roadmap item 18): the "right of access"
 * and "data portability" half of account data rights. Deletion is src/lib/account/delete.ts.
 *
 * The document is plain JSON with a format name and version, so it can be read by a person
 * or loaded by another tool, and so a later change to its shape is visible. It includes:
 *
 * - the profile (email, name, role, creation time),
 * - every practice session with every answer, the feedback it received and its per-dimension
 *   scores, and the question as it was *when the answer was asked* (see `pinQuestions`),
 * - the spaced-repetition cards derived from those answers.
 *
 * It leaves out what is not the user's content: the feedback rate-limit bucket and the
 * background job rows (operational state with operator-facing error text), and the profile
 * picture URL's bytes (only the URL is stored). `docs/account-data.md` lists the decision for
 * every table, and `account-data.test.ts` fails when a new user-owned table is added without one.
 */

export const ACCOUNT_EXPORT_FORMAT = "lattice-account-export";
export const ACCOUNT_EXPORT_VERSION = 1;

/** Sessions read per query, so one request never loads an unbounded join in a single round trip. */
const SESSION_PAGE_SIZE = 100;

export type ExportedQuestion = {
  slug: string;
  title: string;
  prompt: string;
  category: QuestionCategory;
  difficulty: Difficulty;
  /** The version the answer was asked at, which may be older than the question's current one. */
  version: number;
};

export type ExportedFeedback = {
  overallScore: number;
  summary: string;
  evaluator: string;
  rubricVersion: number;
  /** `null` when no prompt was sent, or it was not recorded. */
  promptVersion: number | null;
  createdAt: string;
  scores: { dimension: string; score: number; comment: string | null }[];
  /** What producing it cost; `null` fields were not recorded (older feedback, or offline evaluators). */
  usage: {
    latencyMs: number | null;
    modelCalls: number | null;
    inputTokens: number | null;
    outputTokens: number | null;
  };
};

export type ExportedAnswer = {
  position: number;
  question: ExportedQuestion;
  content: string;
  timeSpentSec: number;
  submittedAt: string | null;
  /** The last in-browser test run for a coding answer, as stored; `null` when there was none. */
  runEvidence: unknown;
  feedback: ExportedFeedback | null;
};

export type ExportedSession = {
  id: string;
  status: string;
  timeLimitSec: number;
  startedAt: string;
  submittedAt: string | null;
  answers: ExportedAnswer[];
};

export type ExportedReviewCard = {
  question: { slug: string; title: string };
  ease: number;
  intervalDays: number;
  repetitions: number;
  lapses: number;
  reviews: number;
  lastScore: number;
  lastReviewedAt: string;
  dueAt: string;
};

export type AccountExport = {
  format: typeof ACCOUNT_EXPORT_FORMAT;
  formatVersion: typeof ACCOUNT_EXPORT_VERSION;
  exportedAt: string;
  account: {
    id: string;
    email: string;
    name: string | null;
    image: string | null;
    role: string;
    createdAt: string;
    /** Set for demo accounts: when the account and its data are purged anyway. */
    demoExpiresAt: string | null;
  };
  practiceSessions: ExportedSession[];
  reviewCards: ExportedReviewCard[];
};

const iso = (date: Date): string => date.toISOString();

/** Stored evidence is JSON text; a row that fails to parse is exported as the raw text, not dropped. */
function parseEvidence(text: string | null): unknown {
  if (text === null) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/**
 * Everything stored about `userId`, or `null` if there is no such user. Read-only. Sessions are
 * fetched in keyset pages (oldest first) and the document is assembled in memory: an account
 * is bounded by how many answers one person can write, and the largest realistic one is a few
 * megabytes. If that ever stops being true, stream the pages instead of collecting them.
 */
export async function exportAccountData(
  prisma: PrismaClient,
  userId: string,
  { now = new Date() }: { now?: Date } = {},
): Promise<AccountExport | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      email: true,
      name: true,
      image: true,
      role: true,
      createdAt: true,
      demoExpiresAt: true,
    },
  });
  if (!user) return null;

  const practiceSessions: ExportedSession[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await prisma.practiceSession.findMany({
      where: { userId },
      orderBy: [{ startedAt: "asc" }, { id: "asc" }],
      take: SESSION_PAGE_SIZE,
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
      select: {
        id: true,
        status: true,
        timeLimitSec: true,
        startedAt: true,
        submittedAt: true,
        answers: {
          orderBy: { position: "asc" },
          select: {
            questionId: true,
            questionVersion: true,
            position: true,
            content: true,
            timeSpentSec: true,
            submittedAt: true,
            runEvidence: true,
            question: {
              select: { slug: true, category: true, version: true, ...contentSelect },
            },
            feedback: {
              select: {
                overallScore: true,
                summary: true,
                evaluator: true,
                rubricVersion: true,
                promptVersion: true,
                createdAt: true,
                latencyMs: true,
                modelCalls: true,
                inputTokens: true,
                outputTokens: true,
                scores: {
                  orderBy: { dimension: "asc" },
                  select: { dimension: true, score: true, comment: true },
                },
              },
            },
          },
        },
      },
    });
    if (page.length === 0) break;

    // One query resolves every answer in the page that was asked at an older question version.
    const pinned = await pinQuestions(
      prisma,
      page.flatMap((session) => session.answers),
    );
    const pinnedByAnswer = new Map(pinned.map((answer, index) => [index, answer]));

    let index = 0;
    for (const session of page) {
      practiceSessions.push({
        id: session.id,
        status: session.status,
        timeLimitSec: session.timeLimitSec,
        startedAt: iso(session.startedAt),
        submittedAt: session.submittedAt ? iso(session.submittedAt) : null,
        answers: session.answers.map((raw) => {
          const answer = pinnedByAnswer.get(index++) ?? raw;
          const { feedback } = answer;
          return {
            position: answer.position,
            question: {
              slug: answer.question.slug,
              title: answer.question.title,
              prompt: answer.question.prompt,
              category: answer.question.category,
              difficulty: answer.question.difficulty,
              version: answer.question.version,
            },
            content: answer.content,
            timeSpentSec: answer.timeSpentSec,
            submittedAt: answer.submittedAt ? iso(answer.submittedAt) : null,
            runEvidence: parseEvidence(answer.runEvidence),
            feedback: feedback
              ? {
                  overallScore: feedback.overallScore,
                  summary: feedback.summary,
                  evaluator: feedback.evaluator,
                  rubricVersion: feedback.rubricVersion,
                  promptVersion: feedback.promptVersion,
                  createdAt: iso(feedback.createdAt),
                  scores: feedback.scores,
                  usage: {
                    latencyMs: feedback.latencyMs,
                    modelCalls: feedback.modelCalls,
                    inputTokens: feedback.inputTokens,
                    outputTokens: feedback.outputTokens,
                  },
                }
              : null,
          };
        }),
      });
    }
    if (page.length < SESSION_PAGE_SIZE) break;
    cursor = page[page.length - 1]!.id;
  }

  const cards = await prisma.reviewCard.findMany({
    where: { userId },
    orderBy: [{ dueAt: "asc" }, { id: "asc" }],
    select: {
      ease: true,
      intervalDays: true,
      repetitions: true,
      lapses: true,
      reviews: true,
      lastScore: true,
      lastReviewedAt: true,
      dueAt: true,
      question: { select: { slug: true, title: true } },
    },
  });

  return {
    format: ACCOUNT_EXPORT_FORMAT,
    formatVersion: ACCOUNT_EXPORT_VERSION,
    exportedAt: iso(now),
    account: {
      id: user.id,
      email: user.email,
      name: user.name,
      image: user.image,
      role: user.role,
      createdAt: iso(user.createdAt),
      demoExpiresAt: user.demoExpiresAt ? iso(user.demoExpiresAt) : null,
    },
    practiceSessions,
    reviewCards: cards.map((card) => ({
      question: card.question,
      ease: card.ease,
      intervalDays: card.intervalDays,
      repetitions: card.repetitions,
      lapses: card.lapses,
      reviews: card.reviews,
      lastScore: card.lastScore,
      lastReviewedAt: iso(card.lastReviewedAt),
      dueAt: iso(card.dueAt),
    })),
  };
}
