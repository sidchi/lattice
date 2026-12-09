-- CreateEnum
CREATE TYPE "FeedbackJobStatus" AS ENUM ('QUEUED', 'RUNNING', 'SUCCEEDED', 'DEAD');

-- DropForeignKey
ALTER TABLE "FeedbackLease" DROP CONSTRAINT "FeedbackLease_answerId_fkey";

-- DropTable: superseded by FeedbackJob, whose claim does the lease's job.
DROP TABLE "FeedbackLease";

-- CreateTable
CREATE TABLE "FeedbackJob" (
    "id" TEXT NOT NULL,
    "answerId" TEXT NOT NULL,
    "status" "FeedbackJobStatus" NOT NULL DEFAULT 'QUEUED',
    "regenerate" BOOLEAN NOT NULL DEFAULT false,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "runAt" TIMESTAMP(3) NOT NULL,
    "lockedBy" TEXT,
    "lockedUntil" TIMESTAMP(3),
    "lastError" TEXT,
    "enqueuedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FeedbackJob_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FeedbackJob_answerId_key" ON "FeedbackJob"("answerId");

-- CreateIndex
CREATE INDEX "FeedbackJob_status_runAt_idx" ON "FeedbackJob"("status", "runAt");

-- AddForeignKey
ALTER TABLE "FeedbackJob" ADD CONSTRAINT "FeedbackJob_answerId_fkey" FOREIGN KEY ("answerId") REFERENCES "Answer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
