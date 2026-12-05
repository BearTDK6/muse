-- AlterTable
ALTER TABLE "Tournament" ADD COLUMN     "blindClockStartedAt" TIMESTAMP(3);
ALTER TABLE "Tournament" ADD COLUMN     "pausedAt" TIMESTAMP(3);
ALTER TABLE "Tournament" ADD COLUMN     "pausedDurationMs" INTEGER NOT NULL DEFAULT 0;
