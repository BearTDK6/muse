-- CreateEnum
CREATE TYPE "BlackjackTableStatus" AS ENUM ('OPEN', 'PLAYING', 'CLOSED');

-- CreateEnum
CREATE TYPE "BlackjackHandStatus" AS ENUM ('BETTING', 'PLAYING', 'DEALER_PLAY', 'SETTLED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "BlackjackActionType" AS ENUM ('BET', 'HIT', 'STAND', 'DEAL', 'SETTLE');

-- CreateEnum
CREATE TYPE "BlackjackPlayerStatus" AS ENUM ('BETTING', 'PLAYING', 'STAND', 'BUST', 'BLACKJACK', 'FIVE_CARD', 'DONE');

-- CreateTable
CREATE TABLE "BlackjackTable" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" "BlackjackTableStatus" NOT NULL DEFAULT 'OPEN',
    "minBet" INTEGER NOT NULL,
    "maxBet" INTEGER NOT NULL,
    "maxPlayers" INTEGER NOT NULL DEFAULT 6,
    "currentDealerSeatNumber" INTEGER,
    "currentHandId" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BlackjackTable_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BlackjackSeat" (
    "id" TEXT NOT NULL,
    "tableId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "seatNumber" INTEGER NOT NULL,
    "chipBalance" BIGINT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "BlackjackSeat_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BlackjackHand" (
    "id" TEXT NOT NULL,
    "tableId" TEXT NOT NULL,
    "handNumber" INTEGER NOT NULL,
    "dealerUserId" TEXT NOT NULL,
    "dealerCards" JSONB NOT NULL,
    "status" "BlackjackHandStatus" NOT NULL DEFAULT 'BETTING',
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "BlackjackHand_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BlackjackHandPlayer" (
    "id" TEXT NOT NULL,
    "handId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "cards" JSONB NOT NULL,
    "bet" BIGINT NOT NULL DEFAULT 0,
    "status" "BlackjackPlayerStatus" NOT NULL DEFAULT 'BETTING',
    "result" TEXT,
    "payout" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "BlackjackHandPlayer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BlackjackAction" (
    "id" TEXT NOT NULL,
    "handId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "actionType" "BlackjackActionType" NOT NULL,
    "amount" BIGINT NOT NULL DEFAULT 0,
    "sequence" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BlackjackAction_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BlackjackSeat_tableId_seatNumber_key" ON "BlackjackSeat"("tableId", "seatNumber");

-- CreateIndex
CREATE UNIQUE INDEX "BlackjackSeat_tableId_userId_key" ON "BlackjackSeat"("tableId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "BlackjackHand_tableId_handNumber_key" ON "BlackjackHand"("tableId", "handNumber");

-- CreateIndex
CREATE UNIQUE INDEX "BlackjackHandPlayer_handId_userId_key" ON "BlackjackHandPlayer"("handId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "BlackjackAction_handId_sequence_key" ON "BlackjackAction"("handId", "sequence");

-- AddForeignKey
ALTER TABLE "BlackjackTable" ADD CONSTRAINT "BlackjackTable_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BlackjackSeat" ADD CONSTRAINT "BlackjackSeat_tableId_fkey" FOREIGN KEY ("tableId") REFERENCES "BlackjackTable"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BlackjackSeat" ADD CONSTRAINT "BlackjackSeat_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BlackjackHand" ADD CONSTRAINT "BlackjackHand_tableId_fkey" FOREIGN KEY ("tableId") REFERENCES "BlackjackTable"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BlackjackHand" ADD CONSTRAINT "BlackjackHand_dealerUserId_fkey" FOREIGN KEY ("dealerUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BlackjackHandPlayer" ADD CONSTRAINT "BlackjackHandPlayer_handId_fkey" FOREIGN KEY ("handId") REFERENCES "BlackjackHand"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BlackjackHandPlayer" ADD CONSTRAINT "BlackjackHandPlayer_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BlackjackAction" ADD CONSTRAINT "BlackjackAction_handId_fkey" FOREIGN KEY ("handId") REFERENCES "BlackjackHand"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BlackjackAction" ADD CONSTRAINT "BlackjackAction_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddCheckConstraint (XB-01): a blackjack seat's chip balance must never
-- go negative. Raw SQL because Prisma 6.19 has no @@check attribute; the
-- constraint is documented on BlackjackSeat.chipBalance in schema.prisma.
ALTER TABLE "BlackjackSeat" ADD CONSTRAINT "BlackjackSeat_chipBalance_non_negative" CHECK ("chipBalance" >= 0);
