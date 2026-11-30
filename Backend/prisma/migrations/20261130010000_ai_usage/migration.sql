-- CreateTable
CREATE TABLE "AiUsage" (
    "id" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "workspace" TEXT NOT NULL,
    "userId" INTEGER,
    "projectId" UUID,
    "jobId" UUID,
    "purpose" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "keySource" TEXT NOT NULL,
    "inputTokens" INTEGER NOT NULL,
    "outputTokens" INTEGER NOT NULL,
    "costMicros" INTEGER,
    "durationMs" INTEGER,

    CONSTRAINT "AiUsage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkspaceBudget" (
    "workspace" TEXT NOT NULL,
    "monthlyLimitMicros" INTEGER,
    "updatedById" INTEGER,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkspaceBudget_pkey" PRIMARY KEY ("workspace")
);

-- CreateIndex
CREATE INDEX "AiUsage_workspace_createdAt_idx" ON "AiUsage"("workspace", "createdAt");

-- CreateIndex
CREATE INDEX "AiUsage_jobId_idx" ON "AiUsage"("jobId");

