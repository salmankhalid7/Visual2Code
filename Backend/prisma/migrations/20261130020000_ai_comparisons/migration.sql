-- AlterTable
ALTER TABLE "GenerationJob" ADD COLUMN     "comparisonId" UUID;

-- CreateTable
CREATE TABLE "AiComparison" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "createdById" INTEGER,
    "input" JSONB NOT NULL,
    "chosenJobId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiComparison_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AiComparison_projectId_createdAt_idx" ON "AiComparison"("projectId", "createdAt");

-- CreateIndex
CREATE INDEX "GenerationJob_comparisonId_idx" ON "GenerationJob"("comparisonId");

-- AddForeignKey
ALTER TABLE "GenerationJob" ADD CONSTRAINT "GenerationJob_comparisonId_fkey" FOREIGN KEY ("comparisonId") REFERENCES "AiComparison"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiComparison" ADD CONSTRAINT "AiComparison_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
