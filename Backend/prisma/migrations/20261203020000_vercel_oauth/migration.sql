-- Connect with Vercel (an integration): remember how the account was connected
-- and the installation short-lived tokens are requested for.
ALTER TABLE "VercelConnection" ADD COLUMN "authKind" TEXT NOT NULL DEFAULT 'token';
ALTER TABLE "VercelConnection" ADD COLUMN "installationId" TEXT;
ALTER TABLE "VercelConnection" ADD COLUMN "accessExpiresAt" TIMESTAMP(3);
