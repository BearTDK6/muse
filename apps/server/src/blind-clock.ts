import { BLIND_LEVELS, blindLevelAt } from '@company-poker-club/poker-engine';

/**
 * TRN-05 — the server-side blind clock (PRD §Module 02: "Blind level
 * phải được quản lý bởi tournament clock phía server, không phụ thuộc
 * vào đồng hồ trình duyệt").
 *
 * The clock is anchored when an admin begins play (`begin`: STARTING →
 * IN_PROGRESS sets `blindClockStartedAt`); while PAUSED the elapsed
 * play time is frozen. Everything here is a pure function of the
 * stored clock fields + the server time at the call, so the same
 * inputs always give the same level — a client clock can never shift
 * it. The HTTP layer (`GET /api/tournaments/:id/clock`) passes
 * `new Date()` as `now`.
 */

export interface BlindClockInput {
  blindClockStartedAt: Date | null;
  pausedAt: Date | null;
  pausedDurationMs: number;
  /** Minutes per blind level (the tournament's `blindInterval`). */
  blindInterval: number;
}

export interface BlindClockState {
  /** False until `begin` anchors the clock. */
  started: boolean;
  /** True only while the tournament is PAUSED. */
  paused: boolean;
  /** Play time elapsed, excluding all pauses, in milliseconds. */
  elapsedMs: number;
  level: number;
  smallBlind: number;
  bigBlind: number;
  /** Wall-clock end of the current level while running; null when not
   * started, paused (the end is frozen — see `levelRemainingMs`), or
   * on the last level (blinds stay there). */
  levelEndsAt: Date | null;
  /** Milliseconds left in the current level; null when not started or
   * on the last level. Frozen while paused. */
  levelRemainingMs: number | null;
}

export function computeBlindClock(input: BlindClockInput, now: Date): BlindClockState {
  const startedAt = input.blindClockStartedAt;
  if (!startedAt) {
    const first = BLIND_LEVELS[0];
    return {
      started: false,
      paused: false,
      elapsedMs: 0,
      level: first.level,
      smallBlind: first.smallBlind,
      bigBlind: first.bigBlind,
      levelEndsAt: null,
      levelRemainingMs: null,
    };
  }
  const paused = input.pausedAt !== null;
  const currentPauseMs = paused ? now.getTime() - input.pausedAt!.getTime() : 0;
  const elapsedMs = Math.max(
    0,
    now.getTime() - startedAt.getTime() - input.pausedDurationMs - currentPauseMs,
  );
  const intervalMs = Math.max(1, input.blindInterval) * 60_000;
  const level = blindLevelAt(elapsedMs / 60_000, input.blindInterval);
  const isLastLevel = level.level >= BLIND_LEVELS.length;
  const levelIndex = level.level - 1;
  const levelRemainingMs = isLastLevel
    ? null
    : (levelIndex + 1) * intervalMs - elapsedMs;
  // The wall-clock end of the level: the anchor + accumulated pauses +
  // the current level's end. While paused this instant is in the past
  // (the clock is frozen), so report null and let clients use the
  // frozen `levelRemainingMs` instead.
  const levelEndsAt =
    !paused && !isLastLevel
      ? new Date(startedAt.getTime() + input.pausedDurationMs + (levelIndex + 1) * intervalMs)
      : null;
  return {
    started: true,
    paused,
    elapsedMs,
    level: level.level,
    smallBlind: level.smallBlind,
    bigBlind: level.bigBlind,
    levelEndsAt,
    levelRemainingMs,
  };
}

export interface PublicBlindClock extends Omit<BlindClockState, 'levelEndsAt'> {
  levelEndsAt: string | null;
  serverTime: string;
}

export function toPublicBlindClock(state: BlindClockState, now: Date): PublicBlindClock {
  return {
    ...state,
    levelEndsAt: state.levelEndsAt ? state.levelEndsAt.toISOString() : null,
    serverTime: now.toISOString(),
  };
}
