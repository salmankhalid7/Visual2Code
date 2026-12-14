-- AlterTable
ALTER TABLE "ProjectShare" ADD COLUMN "allowComments" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "ProjectComment" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "shareId" UUID,
    "authorName" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "route" TEXT NOT NULL DEFAULT '/',
    "x" DOUBLE PRECISION,
    "y" DOUBLE PRECISION,
    "viewportWidth" INTEGER,
    "element" TEXT,
    "versionNumber" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "resolvedById" INTEGER,

    CONSTRAINT "ProjectComment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ProjectComment_projectId_resolvedAt_createdAt_idx" ON "ProjectComment"("projectId", "resolvedAt", "createdAt");

-- AddForeignKey
ALTER TABLE "ProjectComment" ADD CONSTRAINT "ProjectComment_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectComment" ADD CONSTRAINT "ProjectComment_shareId_fkey" FOREIGN KEY ("shareId") REFERENCES "ProjectShare"("id") ON DELETE SET NULL ON UPDATE CASCADE;
