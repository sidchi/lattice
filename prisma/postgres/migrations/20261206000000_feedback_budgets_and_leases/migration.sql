-- CreateTable
CREATE TABLE "FeedbackBudget" (
    "userId" TEXT NOT NULL,
    "tokens" DOUBLE PRECISION NOT NULL,
    "refilledAt" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "FeedbackBudget_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "FeedbackLease" (
    "answerId" TEXT NOT NULL,
    "holder" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FeedbackLease_pkey" PRIMARY KEY ("answerId")
);

-- AddForeignKey
ALTER TABLE "FeedbackBudget" ADD CONSTRAINT "FeedbackBudget_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FeedbackLease" ADD CONSTRAINT "FeedbackLease_answerId_fkey" FOREIGN KEY ("answerId") REFERENCES "Answer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
