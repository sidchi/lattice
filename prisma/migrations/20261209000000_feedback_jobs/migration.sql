-- DropTable: superseded by FeedbackJob, whose claim does the lease's job.
PRAGMA foreign_keys=off;
DROP TABLE "FeedbackLease";
PRAGMA foreign_keys=on;

-- CreateTable
CREATE TABLE "FeedbackJob" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "answerId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "regenerate" BOOLEAN NOT NULL DEFAULT false,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "runAt" DATETIME NOT NULL,
    "lockedBy" TEXT,
    "lockedUntil" DATETIME,
    "lastError" TEXT,
    "enqueuedAt" DATETIME NOT NULL,
    "finishedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "FeedbackJob_answerId_fkey" FOREIGN KEY ("answerId") REFERENCES "Answer" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "FeedbackJob_answerId_key" ON "FeedbackJob"("answerId");

-- CreateIndex
CREATE INDEX "FeedbackJob_status_runAt_idx" ON "FeedbackJob"("status", "runAt");
