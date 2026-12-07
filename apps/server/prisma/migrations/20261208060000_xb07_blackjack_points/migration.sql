-- CreateTable
CREATE TABLE "UserBlackjackPoints" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "totalHands" INTEGER NOT NULL DEFAULT 0,
    "totalWins" INTEGER NOT NULL DEFAULT 0,
    "totalLosses" INTEGER NOT NULL DEFAULT 0,
    "totalPushes" INTEGER NOT NULL DEFAULT 0,
    "totalProfit" INTEGER NOT NULL DEFAULT 0,
    "totalBet" INTEGER NOT NULL DEFAULT 0,
    "totalPayout" INTEGER NOT NULL DEFAULT 0,
    "blackjackCount" INTEGER NOT NULL DEFAULT 0,
    "xiBanCount" INTEGER NOT NULL DEFAULT 0,
    "fiveCardCount" INTEGER NOT NULL DEFAULT 0,
    "handsDealt" INTEGER NOT NULL DEFAULT 0,
    "bestHand" TEXT,

    CONSTRAINT "UserBlackjackPoints_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "UserBlackjackPoints_userId_key" ON "UserBlackjackPoints"("userId");

-- AddForeignKey
ALTER TABLE "UserBlackjackPoints" ADD CONSTRAINT "UserBlackjackPoints_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Leaderboard order (XB-07): profit desc, then wins desc.
CREATE INDEX "UserBlackjackPoints_totalProfit_totalWins_idx" ON "UserBlackjackPoints"("totalProfit" DESC, "totalWins" DESC);
