-- AlterTable
ALTER TABLE "Question" ADD COLUMN     "functionName" TEXT;

-- AlterTable
ALTER TABLE "Answer" ADD COLUMN     "runEvidence" TEXT;

-- CreateTable
CREATE TABLE "CodingExample" (
    "id" TEXT NOT NULL,
    "questionId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "args" TEXT NOT NULL,
    "expected" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CodingExample_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CodingExample_questionId_position_key" ON "CodingExample"("questionId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "CodingExample_questionId_name_key" ON "CodingExample"("questionId", "name");

-- AddForeignKey
ALTER TABLE "CodingExample" ADD CONSTRAINT "CodingExample_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES "Question"("id") ON DELETE CASCADE ON UPDATE CASCADE;

