-- AlterTable
ALTER TABLE "GenerationJob" ADD COLUMN     "cancelRequestedAt" TIMESTAMP(3),
ADD COLUMN     "live" JSONB;

