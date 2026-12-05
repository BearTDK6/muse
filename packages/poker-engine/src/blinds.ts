/** Blind structure (PRD §Module 02): 8 levels, each 10 minutes, driven by the server tournament clock. */
export interface BlindLevel {
  level: number;
  smallBlind: number;
  bigBlind: number;
  durationMinutes: number;
}

export const BLIND_LEVELS: readonly BlindLevel[] = [
  { level: 1, smallBlind: 50, bigBlind: 100, durationMinutes: 10 },
  { level: 2, smallBlind: 100, bigBlind: 200, durationMinutes: 10 },
  { level: 3, smallBlind: 150, bigBlind: 300, durationMinutes: 10 },
  { level: 4, smallBlind: 200, bigBlind: 400, durationMinutes: 10 },
  { level: 5, smallBlind: 300, bigBlind: 600, durationMinutes: 10 },
  { level: 6, smallBlind: 500, bigBlind: 1000, durationMinutes: 10 },
  { level: 7, smallBlind: 750, bigBlind: 1500, durationMinutes: 10 },
  { level: 8, smallBlind: 1000, bigBlind: 2000, durationMinutes: 10 },
];

export const STARTING_CHIPS = 10_000;

/** Blind level in effect `elapsedMinutes` after the tournament started. Stays at the last level.
 * `levelDurationMinutes` overrides each level's duration (a tournament's
 * `blindInterval`, TRN-05): it defaults to the 10 minutes of the PRD
 * blind structure, so existing callers are unaffected. */
export function blindLevelAt(elapsedMinutes: number, levelDurationMinutes = 10): BlindLevel {
  const elapsed = Math.max(0, elapsedMinutes);
  const duration = Math.max(1, levelDurationMinutes);
  let accumulated = 0;
  for (const level of BLIND_LEVELS) {
    if (elapsed < accumulated + duration) return level;
    accumulated += duration;
  }
  return BLIND_LEVELS[BLIND_LEVELS.length - 1];
}
