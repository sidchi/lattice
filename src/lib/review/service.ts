import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import type { Difficulty, QuestionCategory } from "@/generated/prisma/enums";
import { EMPTY_ANSWER_EVALUATOR_ID } from "@/lib/feedback/ids";

import { type CardState, replay } from "./sm2";

/**
 * The review queue: which questions a user should practice again, and when.
 *
 * A {@link ReviewCard} is a cache of the scheduler's output, not a ledger. After any feedback
 * is stored, {@link refreshReviewCard} replays every scored answer the user has given to that
 * question through the scheduler and writes the result. Replaying (rather than nudging the
 * card forward by one step) is what keeps the queue correct when
 *
 * - feedback is regenerated: the new score replaces the old one instead of counting twice;
 * - feedback finishes out of order: attempts are replayed by submission time;
 * - the scoring rules change: replaying history rebuilds every card.
 *
 * The trade-off is one small indexed read per stored feedback (a user rarely has more than a
 * handful of attempts at one question) in exchange for never having a card that disagrees
 * with the history.
 *
 * Attempts that were never really made do not count: an unanswered question is scored by the
 * fixed `empty-answer` evaluator and would otherwise bury a question the user simply skipped
 * under a lapse.
 */

type Db = PrismaClient | Prisma.TransactionClient;

/** How many due questions the dashboard lists before "and N more". */
export const DASHBOARD_DUE_LIMIT = 5;

export type DueQuestion = {
  slug: string;
  title: string;
  category: QuestionCategory;
  difficulty: Difficulty;
  dueAt: Date;
  lastScore: number;
  lapses: number;
};

export type ReviewSummary = {
  /** Questions with a card at all. */
  tracked: number;
  /** Cards due now. */
  dueCount: number;
  /** The most overdue questions, oldest first, at most `limit`. */
  due: DueQuestion[];
  /** When the soonest not-yet-due card comes due; `null` if nothing is waiting. */
  nextDueAt: Date | null;
};

function toData(card: CardState) {
  return {
    ease: card.ease,
    intervalDays: card.intervalDays,
    repetitions: card.repetitions,
    lapses: card.lapses,
    reviews: card.reviews,
    lastScore: card.lastScore,
    lastReviewedAt: card.lastReviewedAt,
    dueAt: card.dueAt,
  };
}

/**
 * Rebuilds the card for one user and question from their scored answers, creating, updating
 * or (when no scored answer is left) deleting it. Safe to call any number of times.
 */
export async function refreshReviewCard(
  db: Db,
  userId: string,
  questionId: string,
): Promise<CardState | null> {
  const rows = await db.feedback.findMany({
    where: {
      evaluator: { not: EMPTY_ANSWER_EVALUATOR_ID },
      answer: { questionId, session: { userId, submittedAt: { not: null } } },
    },
    select: {
      overallScore: true,
      answer: { select: { session: { select: { submittedAt: true } } } },
    },
  });

  const card = replay(
    rows.map((row) => ({ score: row.overallScore, at: row.answer.session.submittedAt! })),
  );
  if (!card) {
    await db.reviewCard.deleteMany({ where: { userId, questionId } });
    return null;
  }
  const data = toData(card);
  await db.reviewCard.upsert({
    where: { userId_questionId: { userId, questionId } },
    create: { userId, questionId, ...data },
    update: data,
  });
  return card;
}

/** {@link refreshReviewCard} for the question and owner of an answer. */
export async function refreshReviewCardForAnswer(db: Db, answerId: string): Promise<void> {
  const answer = await db.answer.findUnique({
    where: { id: answerId },
    select: { questionId: true, session: { select: { userId: true } } },
  });
  if (answer) await refreshReviewCard(db, answer.session.userId, answer.questionId);
}

/** The user's review queue as the dashboard shows it. */
export async function getReviewSummary(
  prisma: PrismaClient,
  userId: string,
  { now = new Date(), limit = DASHBOARD_DUE_LIMIT }: { now?: Date; limit?: number } = {},
): Promise<ReviewSummary> {
  const [tracked, dueCount, due, upcoming] = await Promise.all([
    prisma.reviewCard.count({ where: { userId } }),
    prisma.reviewCard.count({ where: { userId, dueAt: { lte: now } } }),
    prisma.reviewCard.findMany({
      where: { userId, dueAt: { lte: now } },
      orderBy: [{ dueAt: "asc" }, { id: "asc" }],
      take: limit,
      select: {
        dueAt: true,
        lastScore: true,
        lapses: true,
        question: { select: { slug: true, title: true, category: true, difficulty: true } },
      },
    }),
    prisma.reviewCard.findFirst({
      where: { userId, dueAt: { gt: now } },
      orderBy: { dueAt: "asc" },
      select: { dueAt: true },
    }),
  ]);

  return {
    tracked,
    dueCount,
    due: due.map(({ question, ...card }) => ({ ...question, ...card })),
    nextDueAt: upcoming?.dueAt ?? null,
  };
}

/** Ids and time boxes of the user's most overdue questions, for starting a session. */
export async function pickDueQuestions(
  prisma: PrismaClient,
  userId: string,
  count: number,
  now: Date,
): Promise<{ id: string; timeLimitSec: number }[]> {
  const cards = await prisma.reviewCard.findMany({
    where: { userId, dueAt: { lte: now } },
    orderBy: [{ dueAt: "asc" }, { id: "asc" }],
    take: count,
    select: { question: { select: { id: true, timeLimitSec: true } } },
  });
  return cards.map((card) => card.question);
}
