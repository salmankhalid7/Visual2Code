-- Site files: images, fonts and other files the generated site uses.
ALTER TYPE "AssetKind" ADD VALUE 'IMAGE';
ALTER TYPE "AssetKind" ADD VALUE 'FONT';
ALTER TYPE "AssetKind" ADD VALUE 'FILE';

ALTER TABLE "Asset" ADD COLUMN "fileName" TEXT;
ALTER TABLE "Asset" ADD COLUMN "details" JSONB NOT NULL DEFAULT '{}';

CREATE UNIQUE INDEX "Asset_projectId_fileName_key" ON "Asset"("projectId", "fileName");
