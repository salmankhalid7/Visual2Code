-- Copies of projects, and read-only share links.
ALTER TYPE "ProjectVersionSource" ADD VALUE 'DUPLICATE';

CREATE TABLE "ProjectShare" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "token" TEXT NOT NULL,
    "createdById" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "viewCount" INTEGER NOT NULL DEFAULT 0,
    "lastViewedAt" TIMESTAMP(3),

    CONSTRAINT "ProjectShare_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ProjectShare_token_key" ON "ProjectShare"("token");
CREATE INDEX "ProjectShare_projectId_revokedAt_idx" ON "ProjectShare"("projectId", "revokedAt");

ALTER TABLE "ProjectShare" ADD CONSTRAINT "ProjectShare_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProjectShare" ADD CONSTRAINT "ProjectShare_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
