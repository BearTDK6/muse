-- CreateEnum
CREATE TYPE "TableStatus" AS ENUM ('WAITING', 'PLAYING', 'CLOSED');

-- CreateEnum
CREATE TYPE "HandStatus" AS ENUM ('WAITING', 'PRE_FLOP', 'FLOP', 'TURN', 'RIVER', 'SHOWDOWN', 'HAND_COMPLETED');

-- CreateEnum
CREATE TYPE "ActionType" AS ENUM ('FOLD', 'CHECK', 'CALL', 'BET', 'RAISE', 'ALL_IN');

-- CreateTable
CREATE TABLE "PokerTable" (
    "id" TEXT NOT NULL,
    "tournamentId" TEXT NOT NULL,
    "tableNumber" INTEGER NOT NULL,
    "status" "TableStatus" NOT NULL DEFAULT 'WAITING',
    "currentHandId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PokerTable_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TableSeat" (
    "id" TEXT NOT NULL,
    "tableId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "seatNumber" INTEGER NOT NULL,
    "chipBalance" BIGINT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "TableSeat_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Hand" (
    "id" TEXT NOT NULL,
    "tableId" TEXT NOT NULL,
    "handNumber" INTEGER NOT NULL,
    "dealerPosition" INTEGER NOT NULL,
    "communityCards" JSONB NOT NULL,
    "potAmount" BIGINT NOT NULL DEFAULT 0,
    "status" "HandStatus" NOT NULL DEFAULT 'WAITING',
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "Hand_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GameAction" (
    "id" TEXT NOT NULL,
    "handId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "actionType" "ActionType" NOT NULL,
    "amount" BIGINT NOT NULL DEFAULT 0,
    "sequence" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GameAction_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PokerTable_tournamentId_tableNumber_key" ON "PokerTable"("tournamentId", "tableNumber");

-- CreateIndex
CREATE UNIQUE INDEX "TableSeat_tableId_seatNumber_key" ON "TableSeat"("tableId", "seatNumber");

-- CreateIndex
CREATE UNIQUE INDEX "Hand_tableId_handNumber_key" ON "Hand"("tableId", "handNumber");

-- CreateIndex
CREATE UNIQUE INDEX "GameAction_handId_sequence_key" ON "GameAction"("handId", "sequence");

-- AddForeignKey
ALTER TABLE "PokerTable" ADD CONSTRAINT "PokerTable_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "Tournament"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TableSeat" ADD CONSTRAINT "TableSeat_tableId_fkey" FOREIGN KEY ("tableId") REFERENCES "PokerTable"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TableSeat" ADD CONSTRAINT "TableSeat_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Hand" ADD CONSTRAINT "Hand_tableId_fkey" FOREIGN KEY ("tableId") REFERENCES "PokerTable"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GameAction" ADD CONSTRAINT "GameAction_handId_fkey" FOREIGN KEY ("handId") REFERENCES "Hand"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GameAction" ADD CONSTRAINT "GameAction_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddCheckConstraint (DB-02): a seat's chip balance must never go negative.
-- Raw SQL because Prisma 6.19 has no @@check attribute; the constraint is
-- documented on TableSeat.chipBalance in schema.prisma.
ALTER TABLE "TableSeat" ADD CONSTRAINT "TableSeat_chipBalance_non_negative" CHECK ("chipBalance" >= 0);
