-- AlterTable
ALTER TABLE "User" ADD COLUMN     "chipBalance" BIGINT NOT NULL DEFAULT 10000;


-- XB-03: the wallet never goes negative — same CHECK pattern as
-- TableSeat.chipBalance (DB-02) and BlackjackSeat.chipBalance (XB-01).
-- Prisma 6.19 has no @@check attribute, so the constraint lives here.
ALTER TABLE "User" ADD CONSTRAINT "User_chipBalance_non_negative" CHECK ("chipBalance" >= 0);
