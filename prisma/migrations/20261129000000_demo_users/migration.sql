-- AlterTable
ALTER TABLE "User" ADD COLUMN "demoExpiresAt" DATETIME;

-- CreateIndex
CREATE INDEX "User_demoExpiresAt_idx" ON "User"("demoExpiresAt");
