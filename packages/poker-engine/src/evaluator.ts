import type { Card } from './cards.ts';

export type HandCategory =
  | 'high-card'
  | 'pair'
  | 'two-pair'
  | 'three-of-a-kind'
  | 'straight'
  | 'flush'
  | 'full-house'
  | 'four-of-a-kind'
  | 'straight-flush'
  | 'royal-flush';

export const CATEGORY_RANK: Record<HandCategory, number> = {
  'high-card': 1,
  pair: 2,
  'two-pair': 3,
  'three-of-a-kind': 4,
  straight: 5,
  flush: 6,
  'full-house': 7,
  'four-of-a-kind': 8,
  'straight-flush': 9,
  'royal-flush': 10,
};

export interface EvaluatedHand {
  category: HandCategory;
  /** Tiebreaker ranks, highest first, compared lexicographically. */
  tiebreakers: number[];
}

/** Evaluate exactly 5 cards. */
export function evaluate5(cards: readonly Card[]): EvaluatedHand {
  if (cards.length !== 5) {
    throw new Error(`evaluate5 expects exactly 5 cards, got ${cards.length}`);
  }
  const ranksDesc = [...cards].map((c) => c.rank).sort((a, b) => b - a);
  const isFlush = cards.every((c) => c.suit === cards[0].suit);

  // Straight detection, including the wheel A-2-3-4-5 (high card 5).
  const uniqueDesc = [...new Set(ranksDesc)];
  let straightHigh: number | null = null;
  if (uniqueDesc.length === 5) {
    if (uniqueDesc[0] - uniqueDesc[4] === 4) {
      straightHigh = uniqueDesc[0];
    } else if (
      uniqueDesc[0] === 14 &&
      uniqueDesc[1] === 5 &&
      uniqueDesc[2] === 4 &&
      uniqueDesc[3] === 3 &&
      uniqueDesc[4] === 2
    ) {
      straightHigh = 5;
    }
  }

  if (isFlush && straightHigh !== null) {
    if (straightHigh === 14) {
      return { category: 'royal-flush', tiebreakers: [14] };
    }
    return { category: 'straight-flush', tiebreakers: [straightHigh] };
  }

  // Group ranks by count, groups ordered by (count desc, rank desc).
  const counts = new Map<number, number>();
  for (const r of ranksDesc) counts.set(r, (counts.get(r) ?? 0) + 1);
  const groups = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  const pattern = groups.map(([, count]) => count).join(',');

  switch (pattern) {
    case '4,1':
      return { category: 'four-of-a-kind', tiebreakers: [groups[0][0], groups[1][0]] };
    case '3,2':
      return { category: 'full-house', tiebreakers: [groups[0][0], groups[1][0]] };
    case '3,1,1': {
      const kickers = groups.slice(1).map(([rank]) => rank);
      return { category: 'three-of-a-kind', tiebreakers: [groups[0][0], ...kickers] };
    }
    case '2,2,1': {
      const pairs = groups.slice(0, 2).map(([rank]) => rank);
      return { category: 'two-pair', tiebreakers: [...pairs, groups[2][0]] };
    }
    case '2,1,1,1': {
      const kickers = groups.slice(1).map(([rank]) => rank);
      return { category: 'pair', tiebreakers: [groups[0][0], ...kickers] };
    }
    default:
      break;
  }

  if (isFlush) {
    return { category: 'flush', tiebreakers: ranksDesc };
  }
  if (straightHigh !== null) {
    return { category: 'straight', tiebreakers: [straightHigh] };
  }
  return { category: 'high-card', tiebreakers: ranksDesc };
}

/** Compare two evaluated hands: >0 if a wins, <0 if b wins, 0 if tied. */
export function compareHands(a: EvaluatedHand, b: EvaluatedHand): number {
  const byCategory = CATEGORY_RANK[a.category] - CATEGORY_RANK[b.category];
  if (byCategory !== 0) return byCategory;
  const len = Math.max(a.tiebreakers.length, b.tiebreakers.length);
  for (let i = 0; i < len; i++) {
    const diff = (a.tiebreakers[i] ?? 0) - (b.tiebreakers[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** Best 5-card hand out of 7 cards (2 hole cards + 5 community cards). */
export function bestHandFrom7(cards: readonly Card[]): EvaluatedHand {
  if (cards.length !== 7) {
    throw new Error(`bestHandFrom7 expects exactly 7 cards, got ${cards.length}`);
  }
  let best: EvaluatedHand | null = null;
  for (let i = 0; i < 7; i++) {
    for (let j = i + 1; j < 7; j++) {
      const five = cards.filter((_, idx) => idx !== i && idx !== j);
      const evaluated = evaluate5(five);
      if (best === null || compareHands(evaluated, best) > 0) {
        best = evaluated;
      }
    }
  }
  return best as EvaluatedHand;
}
