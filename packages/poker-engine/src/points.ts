/**
 * Fixed ranking points by final rank (PRD §Module 05).
 * Points are awarded once, only after the tournament is Completed.
 */
export function pointsForRank(finalRank: number): number {
  if (!Number.isInteger(finalRank) || finalRank < 1 || finalRank > 20) {
    throw new Error(`finalRank must be an integer between 1 and 20, got ${finalRank}`);
  }
  if (finalRank === 1) return 100;
  if (finalRank === 2) return 80;
  if (finalRank === 3) return 65;
  if (finalRank === 4) return 55;
  if (finalRank <= 6) return 45;
  if (finalRank <= 10) return 30;
  if (finalRank <= 15) return 20;
  return 10;
}
