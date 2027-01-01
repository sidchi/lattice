-- AlterTable
ALTER TABLE "Feedback" ADD COLUMN     "promptVersion" INTEGER;

-- CreateTable
CREATE TABLE "ShadowEvaluation" (
    "id" TEXT NOT NULL,
    "answerId" TEXT NOT NULL,
    "liveEvaluator" TEXT NOT NULL,
    "livePromptVersion" INTEGER,
    "candidateEvaluator" TEXT NOT NULL,
    "candidatePromptVersion" INTEGER,
    "rubricVersion" INTEGER NOT NULL,
    "errorKind" TEXT,
    "liveLatencyMs" INTEGER NOT NULL,
    "liveInputTokens" INTEGER,
    "liveOutputTokens" INTEGER,
    "latencyMs" INTEGER NOT NULL,
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ShadowEvaluation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShadowScore" (
    "id" TEXT NOT NULL,
    "shadowId" TEXT NOT NULL,
    "dimension" TEXT NOT NULL,
    "liveScore" INTEGER NOT NULL,
    "candidateScore" INTEGER NOT NULL,

    CONSTRAINT "ShadowScore_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ShadowEvaluation_answerId_idx" ON "ShadowEvaluation"("answerId");

-- CreateIndex
CREATE INDEX "ShadowEvaluation_createdAt_idx" ON "ShadowEvaluation"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ShadowScore_shadowId_dimension_key" ON "ShadowScore"("shadowId", "dimension");

-- AddForeignKey
ALTER TABLE "ShadowEvaluation" ADD CONSTRAINT "ShadowEvaluation_answerId_fkey" FOREIGN KEY ("answerId") REFERENCES "Answer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShadowScore" ADD CONSTRAINT "ShadowScore_shadowId_fkey" FOREIGN KEY ("shadowId") REFERENCES "ShadowEvaluation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

