/**
 * TET-04 — pure helpers for the Tết stage UI
 * (`apps/web/src/lib/tet/stage.ts`). No React, no browser APIs: the
 * stage component owns rendering, this module owns the rules the stage
 * must never get wrong — above all, *when the answer may be shown*.
 *
 * The answer (and the correct option) is visible only in the
 * `answerReveal` / `scoring` phases, i.e. after the MC has revealed
 * it. Every other phase renders the question only. Bets (V5) are
 * never shown on the stage — they are the MC panel's business
 * (TET-05).
 */

import {
  currentRound,
  type TetGameState,
  type TetPhase,
  type TetScoreEntry,
  type TetTeamId,
} from './engine.ts';
import { TET_ROUNDS } from './setup.ts';
import type { TetSoundKind } from './sound.ts';

/** Whole seconds left on the timer, rounded up (10 s shows "10"). */
export function countdownSeconds(remainingMs: number): number {
  return Math.max(0, Math.ceil(remainingMs / 1000));
}

/** The timer digits the stage shows (`"10"`, `"3"`, `"0"`). */
export function formatCountdown(remainingMs: number): string {
  return String(countdownSeconds(remainingMs));
}

/** Fraction of the timer left, 0..1 (drives the progress bar). */
export function timerFraction(timer: TetGameState['timer'], nowMs: number): number {
  if (timer.durationMs <= 0) return 0;
  const remaining =
    timer.running && timer.deadlineMs !== null
      ? Math.max(0, timer.deadlineMs - nowMs)
      : timer.remainingMs;
  return Math.min(1, Math.max(0, remaining / timer.durationMs));
}

/**
 * True only once the MC has revealed the answer. The stage gates
 * *everything* answer-shaped on this: the answer text, the
 * explanation, and the correct-option highlight.
 */
export function isAnswerRevealed(phase: TetPhase): boolean {
  return phase === 'answerReveal' || phase === 'scoring';
}

/** What the stage's correct/wrong flash should show right now. */
export type TetStageOutcome = 'correct' | 'wrong' | 'none';

export function stageOutcome(state: TetGameState): TetStageOutcome {
  if (state.phase === 'timeUp') {
    // Hết giờ: wrong unless a team already answered correctly
    // (bothAnswer/betting rounds can end the timer that way).
    const anyCorrect = state.answers.A === true || state.answers.B === true;
    return anyCorrect ? 'none' : 'wrong';
  }
  if (isAnswerRevealed(state.phase)) {
    const anyCorrect = state.answers.A === true || state.answers.B === true;
    return anyCorrect ? 'correct' : 'wrong';
  }
  return 'none';
}

/**
 * Which sound fires when the game moves from `prevPhase` into
 * `state.phase`. Plays at most one effect per transition, and never
 * plays the same effect twice for one question:
 * - `timeUp` with no correct answer → `wrong` (once).
 * - `answerReveal` with a correct answer → `correct`; with no
 *   correct answer and no preceding `timeUp` (both teams answered
 *   wrong in V2/V5) → `wrong`.
 * - `gameOver` → `win` (a draw gets the `correct` chime instead).
 */
export function soundForTransition(
  prevPhase: TetPhase,
  state: TetGameState,
): TetSoundKind | null {
  if (state.phase === prevPhase) return null;
  if (state.phase === 'timeUp') {
    const anyCorrect = state.answers.A === true || state.answers.B === true;
    return anyCorrect ? null : 'wrong';
  }
  if (state.phase === 'answerReveal') {
    const anyCorrect = state.answers.A === true || state.answers.B === true;
    if (anyCorrect) return 'correct';
    return prevPhase === 'timeUp' ? null : 'wrong';
  }
  if (state.phase === 'gameOver') {
    return state.winner === 'draw' ? 'correct' : 'win';
  }
  return null;
}

/**
 * Net points each team gained in one round (sum of the applied,
 * 0-clamped deltas in the score log). Drives the round-summary
 * screen.
 */
export function roundScoreDelta(
  scoreLog: readonly TetScoreEntry[],
  roundId: number,
): Record<TetTeamId, number> {
  const delta: Record<TetTeamId, number> = { A: 0, B: 0 };
  for (const entry of scoreLog) {
    if (entry.roundId === roundId) {
      delta[entry.team] += entry.appliedDelta;
    }
  }
  return delta;
}

/** Display name of the current leader, or `null` on a tie. */
export function leaderName(state: TetGameState): string | null {
  if (state.scores.A > state.scores.B) return state.setup.teamA;
  if (state.scores.B > state.scores.A) return state.setup.teamB;
  return null;
}

/** Display name of the winner, or `"Hòa!"` on a draw. */
export function winnerDisplayName(state: TetGameState): string {
  if (state.winner === 'A') return state.setup.teamA;
  if (state.winner === 'B') return state.setup.teamB;
  return 'Hòa!';
}

export interface TetConfettiPiece {
  /** Horizontal position, 0..100 (% of the stage width). */
  leftPct: number;
  /** Fall delay, in milliseconds. */
  delayMs: number;
  /** Fall duration, in milliseconds. */
  durationMs: number;
  /** Piece size in pixels. */
  sizePx: number;
  color: string;
  rotateDeg: number;
  /** True → round piece, false → rectangular piece. */
  round: boolean;
}

export const TET_CONFETTI_COLORS: readonly string[] = [
  '#fcd34d',
  '#ef4444',
  '#22c55e',
  '#f59e0b',
  '#fef3c7',
  '#dc2626',
];

/**
 * Confetti pieces for the champion screen. Deterministic — the values
 * are derived from the index (a small LCG-style mix), never from
 * `Math.random`, so the layout is stable across renders and SSR.
 */
export function confettiPieces(count: number): TetConfettiPiece[] {
  const pieces: TetConfettiPiece[] = [];
  for (let i = 0; i < count; i += 1) {
    const mix = (i * 2654435761) % 4294967296;
    pieces.push({
      leftPct: mix % 100,
      delayMs: (mix >>> 8) % 1200,
      durationMs: 2600 + ((mix >>> 4) % 1400),
      sizePx: 8 + ((mix >>> 12) % 9),
      color: TET_CONFETTI_COLORS[i % TET_CONFETTI_COLORS.length],
      rotateDeg: (mix >>> 16) % 360,
      round: i % 2 === 0,
    });
  }
  return pieces;
}

/** Name of the next round, or `null` when the game is over. */
export function nextRoundName(state: TetGameState): string | null {
  const round = currentRound(state);
  const next = TET_ROUNDS[round.id];
  return next === undefined ? null : `Vòng ${next.id} — ${next.name}`;
}

/**
 * QA TET-04 — teams that have already recorded an answer on the
 * current question (V2/V5 both-answer rounds). The stage shows this
 * as "đã trả lời" feedback; it never reveals *whether* the answer
 * was correct — that stays hidden until the reveal.
 */
export function answeredTeams(state: TetGameState): TetTeamId[] {
  return (['A', 'B'] as const).filter(
    (team) => state.answers[team] !== undefined,
  );
}
