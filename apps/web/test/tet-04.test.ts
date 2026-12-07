/**
 * TET-04 — tests for the Tết stage helpers (`sound.ts`, `stage.ts`).
 * Pure functions: no React, no browser APIs, run with plain
 * `node --test` like the other `lib/tet` tests.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buzz,
  createGame,
  markAnswer,
  recordAnswer,
  showQuestion,
  startTimerAction,
  type TetGameState,
} from '../src/lib/tet/engine.ts';
import {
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
  winnerDisplayName,
  TET_CONFETTI_COLORS,
} from '../src/lib/tet/stage.ts';
import {
  playTetSound,
  tetSoundSchedule,
  TET_SOUND_KINDS,
  type TetSoundKind,
} from '../src/lib/tet/sound.ts';
import { defaultSetup } from '../src/lib/tet/setup.ts';

const NOW = 1_000_000;

/** A game state with the given fields overridden (test-only). */
function withState(overrides: Partial<TetGameState>): TetGameState {
  return { ...createGame(defaultSetup()), ...overrides };
}

/** Drive a V1 question to `answerReveal` with a correct answer. */
function revealedCorrect(): TetGameState {
  let state = createGame(defaultSetup());
  state = showQuestion(state);
  state = startTimerAction(state, NOW);
  state = buzz(state, 'A', NOW);
  state = markAnswer(state, 'A', true, NOW);
  return state;
}

describe('TET-04 sound schedules', () => {
  for (const kind of TET_SOUND_KINDS) {
    it(`${kind} has a non-empty schedule of well-formed notes`, () => {
      const schedule = tetSoundSchedule(kind);
      assert.ok(schedule.length > 0, kind);
      let prevAt = -1;
      for (const note of schedule) {
        assert.ok(note.freq > 0, 'freq');
        assert.ok(note.durMs > 0, 'durMs');
        assert.ok(note.atMs >= prevAt, 'notes are ordered');
        assert.ok(note.gain > 0 && note.gain <= 1, 'gain');
        prevAt = note.atMs;
      }
    });
  }

  it('correct ascends, wrong descends, win ends on the highest note', () => {
    const correct = tetSoundSchedule('correct');
    assert.ok(correct[correct.length - 1].freq > correct[0].freq);
    const wrong = tetSoundSchedule('wrong');
    assert.ok(wrong[wrong.length - 1].freq < wrong[0].freq);
    const win = tetSoundSchedule('win');
    assert.equal(win.length, 6);
    assert.equal(win[win.length - 1].freq, Math.max(...win.map((n) => n.freq)));
  });

  it('unknown kinds schedule nothing', () => {
    assert.deepEqual(
      tetSoundSchedule('nope' as TetSoundKind),
      [],
    );
  });

  it('playTetSound no-ops without an AudioContext (node)', () => {
    assert.equal(playTetSound('correct'), false);
    assert.equal(playTetSound('win'), false);
  });
});

describe('TET-04 countdown', () => {
  it('rounds up to whole seconds, never below 0', () => {
    assert.equal(countdownSeconds(10_000), 10);
    assert.equal(countdownSeconds(10_001), 11);
    assert.equal(countdownSeconds(500), 1);
    assert.equal(countdownSeconds(0), 0);
    assert.equal(countdownSeconds(-250), 0);
  });

  it('formats as plain seconds', () => {
    assert.equal(formatCountdown(10_000), '10');
    assert.equal(formatCountdown(0), '0');
  });

  it('timerFraction is 1 when full, 0.5 at half, 0 when empty', () => {
    const full = createGame(defaultSetup());
    assert.equal(timerFraction(full.timer, NOW), 1);
    const half = withState({
      timer: { durationMs: 10_000, deadlineMs: NOW + 5_000, remainingMs: 5_000, running: true },
    });
    assert.equal(timerFraction(half.timer, NOW), 0.5);
    const empty = withState({
      timer: { durationMs: 10_000, deadlineMs: null, remainingMs: 0, running: false },
    });
    assert.equal(timerFraction(empty.timer, NOW), 0);
  });
});

describe('TET-04 answer reveal gating', () => {
  it('is revealed only in answerReveal / scoring', () => {
    for (const phase of [
      'ready',
      'questionVisible',
      'timerRunning',
      'answering',
      'timeUp',
    ] as const) {
      assert.equal(isAnswerRevealed(phase), false, phase);
    }
    assert.equal(isAnswerRevealed('answerReveal'), true);
    assert.equal(isAnswerRevealed('scoring'), true);
  });

  it('stageOutcome is none before the reveal, correct/wrong after', () => {
    assert.equal(stageOutcome(createGame(defaultSetup())), 'none');
    assert.equal(stageOutcome(revealedCorrect()), 'correct');
    const bothWrong = withState({
      roundIndex: 1,
      phase: 'answerReveal',
      answers: { A: false, B: false },
    });
    assert.equal(stageOutcome(bothWrong), 'wrong');
    const timeUp = withState({ phase: 'timeUp', answers: {} });
    assert.equal(stageOutcome(timeUp), 'wrong');
    // A team already answered correctly before the timer ran out:
    // the stage must not flash "wrong".
    const timeUpCorrect = withState({
      phase: 'timeUp',
      answers: { A: true },
    });
    assert.equal(stageOutcome(timeUpCorrect), 'none');
  });
});

describe('TET-04 transition sounds', () => {
  it('plays nothing for a non-transition or a neutral phase', () => {
    const state = createGame(defaultSetup());
    assert.equal(soundForTransition('ready', state), null);
    assert.equal(soundForTransition('ready', showQuestion(state)), null);
  });

  it('wrong on timeUp with no correct answer', () => {
    const state = withState({ phase: 'timeUp', answers: {} });
    assert.equal(soundForTransition('timerRunning', state), 'wrong');
  });

  it('correct on reveal with a correct answer, wrong only once', () => {
    const state = revealedCorrect();
    assert.equal(soundForTransition('answering', state), 'correct');
    // timeUp already played the wrong sound: the reveal stays silent.
    const afterTimeUp = withState({
      phase: 'answerReveal',
      answers: { A: false, B: false },
    });
    assert.equal(soundForTransition('timeUp', afterTimeUp), null);
    // ...but both teams answering wrong in V2 goes straight to the
    // reveal, so the wrong sound fires there instead.
    const bothWrong = withState({
      roundIndex: 1,
      phase: 'answerReveal',
      answers: { A: false, B: false },
    });
    assert.equal(soundForTransition('timerRunning', bothWrong), 'wrong');
  });

  it('win on gameOver with a winner, correct chime on a draw', () => {
    const won = withState({ phase: 'gameOver', winner: 'A' });
    assert.equal(soundForTransition('scoring', won), 'win');
    const draw = withState({ phase: 'gameOver', winner: 'draw' });
    assert.equal(soundForTransition('scoring', draw), 'correct');
  });

  it('a V2 game driven through the engine sounds right end to end', () => {
    let state = withState({ roundIndex: 1, phase: 'ready' });
    state = showQuestion(state);
    state = startTimerAction(state, NOW);
    state = recordAnswer(state, 'A', true, NOW);
    state = recordAnswer(state, 'B', false, NOW);
    assert.equal(state.phase, 'answerReveal');
    assert.equal(soundForTransition('timerRunning', state), 'correct');
  });
});

describe('TET-04 round summary helpers', () => {
  it('roundScoreDelta sums the applied (clamped) deltas per round', () => {
    const log = [
      { roundId: 1, questionIndex: 0, team: 'A', delta: 10, appliedDelta: 10, reason: '' },
      { roundId: 1, questionIndex: 1, team: 'A', delta: 10, appliedDelta: 10, reason: '' },
      { roundId: 1, questionIndex: 1, team: 'B', delta: 10, appliedDelta: 10, reason: '' },
      { roundId: 2, questionIndex: 0, team: 'A', delta: 20, appliedDelta: 20, reason: '' },
    ] as TetGameState['scoreLog'];
    assert.deepEqual(roundScoreDelta(log, 1), { A: 20, B: 10 });
    assert.deepEqual(roundScoreDelta(log, 2), { A: 20, B: 0 });
    assert.deepEqual(roundScoreDelta(log, 5), { A: 0, B: 0 });
  });

  it('leaderName follows the scores, null on a tie', () => {
    const setup = defaultSetup();
    assert.equal(leaderName(withState({ scores: { A: 30, B: 10 } })), setup.teamA);
    assert.equal(leaderName(withState({ scores: { A: 10, B: 30 } })), setup.teamB);
    assert.equal(leaderName(withState({ scores: { A: 20, B: 20 } })), null);
  });

  it('winnerDisplayName uses team names, "Hòa!" on a draw', () => {
    const setup = defaultSetup();
    assert.equal(winnerDisplayName(withState({ winner: 'A' })), setup.teamA);
    assert.equal(winnerDisplayName(withState({ winner: 'B' })), setup.teamB);
    assert.equal(winnerDisplayName(withState({ winner: 'draw' })), 'Hòa!');
  });

  it('nextRoundName names the next round, null after round 5', () => {
    assert.equal(nextRoundName(withState({ roundIndex: 0 })), 'Vòng 2 — Xáo chữ');
    assert.equal(nextRoundName(withState({ roundIndex: 3 })), 'Vòng 5 — Chung kết');
    assert.equal(nextRoundName(withState({ roundIndex: 4 })), null);
  });
});

describe('TET-04 confetti', () => {
  it('is deterministic: same input, same pieces', () => {
    assert.deepEqual(confettiPieces(48), confettiPieces(48));
  });

  it('stays inside the stage with sane sizes and palette colors', () => {
    const pieces = confettiPieces(48);
    assert.equal(pieces.length, 48);
    for (const piece of pieces) {
      assert.ok(piece.leftPct >= 0 && piece.leftPct < 100, 'leftPct');
      assert.ok(piece.delayMs >= 0 && piece.delayMs < 1200, 'delayMs');
      assert.ok(piece.durationMs >= 2600 && piece.durationMs < 4000, 'durationMs');
      assert.ok(piece.sizePx >= 8 && piece.sizePx <= 16, 'sizePx');
      assert.ok(TET_CONFETTI_COLORS.includes(piece.color), 'color');
    }
    // Not all pieces identical (the mix actually varies).
    const lefts = new Set(pieces.map((piece) => piece.leftPct));
    assert.ok(lefts.size > 10, 'confetti varies');
  });
});
