-- Automatic backup to GitHub: push every new version, and say when it couldn't.
ALTER TABLE "ProjectRepository" ADD COLUMN "autoPush" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ProjectRepository" ADD COLUMN "lastError" TEXT;
ALTER TABLE "ProjectRepository" ADD COLUMN "lastErrorAt" TIMESTAMP(3);
