/**
 * QA TET-04 — independent edge-case checks for the Tết stage helpers
 * (`sound.ts`, `stage.ts`), written against the dev commit `2731b79`
 * without reusing the dev test's cases. Kept as regression tests.
 *
 * Focus: exact countdown boundaries, timerFraction's paused / expired /
 * degenerate branches, answer gating in the phases the dev test did
 * not enumerate (`roundOver`, `gameOver`), sound deduplication for
 * same-phase transitions, clamped/negative round deltas (V5 bets),
 * and confetti staying non-negative at large indices (the `>>` →
 * `>>>` sign fix the dev made during TET-04).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createGame,
  expireTimer,
  forceExpireTimer,
  buzz,
  recordAnswer,
  showQuestion,
  startTimerAction,
  type TetGameState,
  type TetPhase,
} from '../src/lib/tet/engine.ts';
import {
  answeredTeams,
  confettiPieces,
  countdownSeconds,
  formatCountdown,
  isAnswerRevealed,
  leaderName,
  nextRoundName,
  roundScoreDelta,
  soundForTransition,
  stageOutcome,
  timerFraction,
  TET_CONFETTI_COLORS,
} from '../src/lib/tet/stage.ts';
import {
  playTetSound,
  tetSoundSchedule,
} from '../src/lib/tet/sound.ts';
import { defaultSetup } from '../src/lib/tet/setup.ts';

const NOW = 1_000_000;

/** A game state with the given fields overridden (test-only). */
function withState(overrides: Partial<TetGameState>): TetGameState {
  return { ...createGame(defaultSetup()), ...overrides };
}

describe('QA TET-04 countdown boundaries', () => {
  it('counts down to the exact second at every boundary', () => {
    assert.equal(countdownSeconds(1000), 1);
    assert.equal(countdownSeconds(1001), 2);
    assert.equal(countdownSeconds(999), 1);
    assert.equal(countdownSeconds(1), 1);
    assert.equal(countdownSeconds(0), 0);
    assert.equal(countdownSeconds(-1), 0);
    assert.equal(countdownSeconds(20_000), 20);
    assert.equal(countdownSeconds(19_999), 20);
  });

  it('formats the boundary values as plain seconds', () => {
    assert.equal(formatCountdown(1000), '1');
    assert.equal(formatCountdown(1001), '2');
    assert.equal(formatCountdown(999), '1');
  });
});

describe('QA TET-04 timerFraction branches', () => {
  it('a paused timer uses remainingMs even with a future deadline', () => {
    const paused = withState({
      timer: {
        durationMs: 10_000,
        deadlineMs: NOW + 9_000,
        remainingMs: 3_000,
        running: false,
      },
    });
    assert.equal(timerFraction(paused.timer, NOW), 0.3);
  });

  it('a running timer whose deadline passed reads 0', () => {
    const expired = withState({
      timer: {
        durationMs: 10_000,
        deadlineMs: NOW - 500,
        remainingMs: 0,
        running: true,
      },
    });
    assert.equal(timerFraction(expired.timer, NOW), 0);
  });

  it('a running timer with no deadline falls back to remainingMs', () => {
    const noDeadline = withState({
      timer: {
        durationMs: 10_000,
        deadlineMs: null,
        remainingMs: 7_500,
        running: true,
      },
    });
    assert.equal(timerFraction(noDeadline.timer, NOW), 0.75);
  });

  it('a zero-length timer reads 0 instead of dividing by zero', () => {
    const zero = withState({
      timer: {
        durationMs: 0,
        deadlineMs: null,
        remainingMs: 0,
        running: false,
      },
    });
    assert.equal(timerFraction(zero.timer, NOW), 0);
  });

  it('caps at 1 when the deadline lies beyond the duration', () => {
    const over = withState({
      timer: {
        durationMs: 10_000,
        deadlineMs: NOW + 20_000,
        remainingMs: 10_000,
        running: true,
      },
    });
    assert.equal(timerFraction(over.timer, NOW), 1);
  });
});

describe('QA TET-04 answer gating in every phase', () => {
  it('is not revealed in roundOver or gameOver either', () => {
    assert.equal(isAnswerRevealed('roundOver'), false);
    assert.equal(isAnswerRevealed('gameOver'), false);
  });

  it('stageOutcome stays none outside reveal/timeUp', () => {
    assert.equal(
      stageOutcome(withState({ phase: 'roundOver', answers: { A: true } })),
      'none',
    );
    assert.equal(
      stageOutcome(withState({ phase: 'gameOver', winner: 'A', answers: { A: true } })),
      'none',
    );
    assert.equal(
      stageOutcome(withState({ phase: 'questionVisible', answers: { A: true } })),
      'none',
    );
  });

  it('stageOutcome in scoring follows the answers', () => {
    assert.equal(
      stageOutcome(withState({ phase: 'scoring', answers: { A: true } })),
      'correct',
    );
    assert.equal(
      stageOutcome(withState({ phase: 'scoring', answers: { B: false } })),
      'wrong',
    );
  });

  it('timeUp with a correct answer from team B does not flash wrong', () => {
    assert.equal(
      stageOutcome(withState({ phase: 'timeUp', answers: { B: true } })),
      'none',
    );
  });
});

describe('QA TET-04 transition sounds never double-play', () => {
  it('the same phase twice in a row is silent for every phase', () => {
    const phases: TetPhase[] = [
      'ready',
      'questionVisible',
      'timerRunning',
      'answering',
      'timeUp',
      'answerReveal',
      'scoring',
      'roundOver',
      'gameOver',
    ];
    for (const phase of phases) {
      const state = withState({
        phase,
        answers: {},
        winner: phase === 'gameOver' ? 'A' : null,
      });
      assert.equal(soundForTransition(phase, state), null, phase);
    }
  });

  it('timeUp with a correct answer is silent', () => {
    const state = withState({ phase: 'timeUp', answers: { A: true } });
    assert.equal(soundForTransition('timerRunning', state), null);
  });

  it('a correct reveal after timeUp still plays correct (only wrong is suppressed)', () => {
    const state = withState({ phase: 'answerReveal', answers: { A: true } });
    assert.equal(soundForTransition('timeUp', state), 'correct');
  });

  it('scoring and roundOver transitions are silent', () => {
    assert.equal(
      soundForTransition(
        'answerReveal',
        withState({ phase: 'scoring', answers: { A: true } }),
      ),
      null,
    );
    assert.equal(
      soundForTransition(
        'scoring',
        withState({ phase: 'roundOver' }),
      ),
      null,
    );
  });
});

describe('QA TET-04 round deltas with V5 bets', () => {
  it('sums negative applied deltas and ignores the unclamped delta', () => {
    const log = [
      // A bet 500 but only had 390: delta -500, applied -390 (floor 0).
      { roundId: 5, questionIndex: 0, team: 'A', delta: -500, appliedDelta: -390, reason: '' },
      { roundId: 5, questionIndex: 0, team: 'B', delta: 40, appliedDelta: 40, reason: '' },
      { roundId: 5, questionIndex: 1, team: 'A', delta: 100, appliedDelta: 100, reason: '' },
      { roundId: 4, questionIndex: 0, team: 'A', delta: 30, appliedDelta: 30, reason: '' },
    ] as TetGameState['scoreLog'];
    assert.deepEqual(roundScoreDelta(log, 5), { A: -290, B: 40 });
    assert.deepEqual(roundScoreDelta(log, 4), { A: 30, B: 0 });
  });

  it('leaderName is null on a 0-0 tie', () => {
    assert.equal(leaderName(withState({ scores: { A: 0, B: 0 } })), null);
  });
});

describe('QA TET-04 confetti stays in range at large indices', () => {
  it('zero pieces for a zero count', () => {
    assert.deepEqual(confettiPieces(0), []);
  });

  it('every piece is non-negative and in range up to 500 pieces', () => {
    // The dev fixed a `>>` sign bug here: with a signed shift, pieces
    // past index ~2 would go negative. 500 pieces exercises it hard.
    const pieces = confettiPieces(500);
    assert.equal(pieces.length, 500);
    for (const piece of pieces) {
      assert.ok(piece.leftPct >= 0 && piece.leftPct < 100, 'leftPct');
      assert.ok(piece.delayMs >= 0 && piece.delayMs < 1200, 'delayMs');
      assert.ok(
        piece.durationMs >= 2600 && piece.durationMs < 4000,
        'durationMs',
      );
      assert.ok(piece.sizePx >= 8 && piece.sizePx <= 16, 'sizePx');
      assert.ok(piece.rotateDeg >= 0 && piece.rotateDeg < 360, 'rotateDeg');
      assert.ok(TET_CONFETTI_COLORS.includes(piece.color), 'color');
    }
    assert.deepEqual(confettiPieces(200), confettiPieces(200));
  });
});

describe('QA TET-04 force-expire ("Hết giờ" button)', () => {
  /** A V1 question with the timer running and ~9 s left. */
  function runningV1(): TetGameState {
    let state = createGame(defaultSetup());
    state = showQuestion(state);
    state = startTimerAction(state, NOW);
    return state;
  }

  it('ends the question immediately, even with time left', () => {
    const state = forceExpireTimer(runningV1(), NOW + 1_000);
    assert.equal(state.phase, 'timeUp');
    assert.equal(state.timer.running, false);
  });

  it('is a no-op outside timerRunning', () => {
    const ready = createGame(defaultSetup());
    assert.equal(forceExpireTimer(ready, NOW).phase, 'ready');
    let answering = runningV1();
    answering = buzz(answering, 'A', NOW);
    assert.equal(answering.phase, 'answering');
    assert.equal(forceExpireTimer(answering, NOW).phase, 'answering');
    const timeUp = forceExpireTimer(runningV1(), NOW);
    assert.equal(forceExpireTimer(timeUp, NOW).phase, 'timeUp');
  });

  it('the tick path still refuses to expire early (guards the distinction)', () => {
    // expireTimer is the auto-expiry used by the 100 ms tick: it must
    // NOT fire before the deadline, or the timer would end by itself.
    // The "Hết giờ" button must use forceExpireTimer, not this.
    const state = expireTimer(runningV1(), NOW + 1_000);
    assert.equal(state.phase, 'timerRunning');
  });

  it('a half-answered V2 question keeps its answer and scores nothing', () => {
    let state = withState({ roundIndex: 1, phase: 'ready' });
    state = showQuestion(state);
    state = startTimerAction(state, NOW);
    state = recordAnswer(state, 'A', true, NOW);
    assert.deepEqual(answeredTeams(state), ['A']);
    assert.equal(state.phase, 'timerRunning');
    const expired = forceExpireTimer(state, NOW + 1_000);
    assert.equal(expired.phase, 'timeUp');
    assert.deepEqual(expired.answers, { A: true });
    assert.deepEqual(expired.pendingScores, []);
  });
});

describe('QA TET-04 answered-teams feedback (V2/V5 stage hint)', () => {
  it('is empty before anyone answers, lists teams as they answer', () => {
    let state = withState({ roundIndex: 1, phase: 'ready' });
    assert.deepEqual(answeredTeams(state), []);
    state = showQuestion(state);
    state = startTimerAction(state, NOW);
    state = recordAnswer(state, 'B', false, NOW);
    assert.deepEqual(answeredTeams(state), ['B']);
    state = recordAnswer(state, 'A', true, NOW);
    assert.deepEqual(answeredTeams(state), ['A', 'B']);
    assert.equal(state.phase, 'answerReveal');
  });
});

describe('QA TET-04 next round names', () => {
  it('names rounds 3 and 4', () => {
    assert.equal(
      nextRoundName(withState({ roundIndex: 1 })),
      'Vòng 3 — Đuổi hình bắt chữ',
    );
    assert.equal(
      nextRoundName(withState({ roundIndex: 2 })),
      'Vòng 4 — Đấu trí ngày Xuân',
    );
  });
});

describe('QA TET-04 sound schedules and playback safety', () => {
  it('every schedule has ordered start times and gains in (0, 1]', () => {
    for (const kind of ['correct', 'wrong', 'win'] as const) {
      const schedule = tetSoundSchedule(kind);
      let prevAt = -1;
      for (const note of schedule) {
        assert.ok(note.atMs >= prevAt, `${kind} ordered`);
        assert.ok(note.gain > 0 && note.gain <= 1, `${kind} gain`);
        assert.ok(note.freq > 0, `${kind} freq`);
        prevAt = note.atMs;
      }
    }
    const win = tetSoundSchedule('win');
    assert.equal(
      win.reduce((max, n) => Math.max(max, n.atMs + n.durMs), 0),
      1160,
    );
  });

  it('playTetSound never throws when AudioContext itself throws', () => {
    const g = globalThis as unknown as Record<string, unknown>;
    const saved = g.AudioContext;
    g.AudioContext = class {
      constructor() {
        throw new Error('no audio device');
      }
    };
    try {
      assert.equal(playTetSound('correct'), false);
      assert.equal(playTetSound('win'), false);
    } finally {
      if (saved === undefined) {
        delete g.AudioContext;
      } else {
        g.AudioContext = saved;
      }
    }
  });
});
