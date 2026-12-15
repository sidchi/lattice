-- AlterTable
ALTER TABLE "Feedback" ADD COLUMN "latencyMs" INTEGER;
ALTER TABLE "Feedback" ADD COLUMN "modelCalls" INTEGER;
ALTER TABLE "Feedback" ADD COLUMN "inputTokens" INTEGER;
ALTER TABLE "Feedback" ADD COLUMN "outputTokens" INTEGER;
