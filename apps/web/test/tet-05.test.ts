/**
 * TET-05 — tests for the MC host panel helpers (`host.ts`) and the
 * two new engine transitions it needs (`selectQuestion`,
 * `resetTimerAction`). Pure functions: no React, no browser APIs,
 * run with plain `node --test` like the other `lib/tet` tests.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyScore,
  buzz,
  createGame,
  currentRound,
  forceExpireTimer,
  markAnswer,
  nextQuestion,
  nextRound,
  parseGame,
  placeBet,
  resetTimerAction,
  resumeGame,
  revealAnswer,
  selectQuestion,
  serializeGame,
  showQuestion,
  startTimerAction,
  type TetGameState,
} from '../src/lib/tet/engine.ts';
import {
  HOST_SHORTCUTS,
  applyHostAction,
  modeLabel,
  phaseLabel,
  questionStatuses,
  resolveShortcut,
  type HostAction,
} from '../src/lib/tet/host.ts';
import { defaultSetup } from '../src/lib/tet/setup.ts';

const NOW = 1_000_000;

/** A game state with the given fields overridden (test-only). */
function withState(overrides: Partial<TetGameState>): TetGameState {
  return { ...createGame(defaultSetup()), ...overrides };
}

/** Drive a V1 question to `scoring` with team A correct. */
function scoredV1(): TetGameState {
  let state = createGame(defaultSetup());
  state = showQuestion(state);
  state = startTimerAction(state, NOW);
  state = buzz(state, 'A', NOW);
  state = markAnswer(state, 'A', true, NOW);
  state = revealAnswer(state);
  state = applyScore(state);
  return state;
}

/** Advance the game to the given round (1-based), phase `ready`. */
function atRound(roundId: number): TetGameState {
  let state = createGame(defaultSetup());
  while (currentRound(state).id < roundId) {
    state = showQuestion(state);
    state = startTimerAction(state, NOW);
    state = forceExpireTimer(state, NOW);
    state = revealAnswer(state);
    // No answers: nothing pending, score applies cleanly.
    state = applyScore(state);
    state = nextQuestion(state);
    if (state.phase === 'roundOver') state = nextRound(state);
  }
  return state;
}

describe('TET-05 selectQuestion (engine)', () => {
  it('jumps to another question in the same round from ready', () => {
    const state = selectQuestion(createGame(defaultSetup()), 4);
    assert.equal(state.questionIndex, 4);
    assert.equal(state.phase, 'ready');
    assert.deepEqual(state.scores, { A: 0, B: 0 });
  });

  it('refuses to move outside the ready phase', () => {
    const shown = showQuestion(createGame(defaultSetup()));
    assert.equal(selectQuestion(shown, 3), shown);
    const timed = startTimerAction(shown, NOW);
    assert.equal(selectQuestion(timed, 3), timed);
  });

  it('refuses out-of-range indexes and the current question', () => {
    const state = createGame(defaultSetup());
    assert.equal(selectQuestion(state, -1), state);
    assert.equal(selectQuestion(state, 10), state);
    assert.equal(selectQuestion(state, 0), state);
  });

  it('refuses a question that already has a score', () => {
    // Score question 0, move to question 1, then try to go back.
    const scored = scoredV1();
    assert.equal(scored.phase, 'scoring');
    const next = nextQuestion(scored);
    assert.equal(next.questionIndex, 1);
    assert.equal(selectQuestion(next, 0), next);
    // An unscored later question is still pickable.
    assert.equal(selectQuestion(next, 3).questionIndex, 3);
  });

  it('clears V5 bets when jumping (a bet belongs to its question)', () => {
    // Round 5 with points on the board, so bets are placeable.
    let state = withState({ roundIndex: 4, scores: { A: 100, B: 80 } });
    state = placeBet(state, 'A', 50);
    state = placeBet(state, 'B', 40);
    assert.deepEqual(state.bets, { A: 50, B: 40 });
    const moved = selectQuestion(state, 2);
    assert.deepEqual(moved.bets, { A: 0, B: 0 });
    assert.equal(moved.questionIndex, 2);
  });
});

describe('TET-05 scoredQuestions (live fix: zero-point questions)', () => {
  /** Play a V1 question to `scoring` with no points for anyone. */
  function scoredZero(): TetGameState {
    let state = createGame(defaultSetup());
    state = showQuestion(state);
    state = startTimerAction(state, NOW);
    state = forceExpireTimer(state, NOW);
    state = revealAnswer(state);
    state = applyScore(state);
    return state;
  }

  it('a question scored with no points still counts as scored', () => {
    const state = scoredZero();
    assert.equal(state.phase, 'scoring');
    assert.deepEqual(state.scores, { A: 0, B: 0 });
    assert.deepEqual(state.scoreLog, []);
    assert.deepEqual(state.scoredQuestions, [{ roundId: 1, questionIndex: 0 }]);
    // The picker marks it done and refuses to jump back to it.
    assert.deepEqual(questionStatuses(state)[0], {
      index: 0,
      scored: true,
      current: true,
    });
    const next = nextQuestion(state);
    assert.equal(selectQuestion(next, 0), next);
  });

  it('undo takes the question back out of the scored list', () => {
    let state = scoredV1();
    assert.deepEqual(state.scoredQuestions, [{ roundId: 1, questionIndex: 0 }]);
    state = applyHostAction(state, 'undoScore', NOW);
    assert.deepEqual(state.scoredQuestions, []);
    assert.equal(state.phase, 'answerReveal');
    state = applyHostAction(state, 'applyScore', NOW);
    assert.deepEqual(state.scoredQuestions, [{ roundId: 1, questionIndex: 0 }]);
  });

  it('serialize/parse round-trips the scored list', () => {
    const state = scoredZero();
    const restored = parseGame(serializeGame(state), NOW);
    assert.notEqual(restored, null);
    assert.deepEqual(restored?.scoredQuestions, [
      { roundId: 1, questionIndex: 0 },
    ]);
    const next = nextQuestion(restored as TetGameState);
    assert.equal(selectQuestion(next, 0), next);
  });

  it('an old save without the list rebuilds it from the score log', () => {
    const state = scoredV1();
    const raw = JSON.parse(serializeGame(state)) as Record<string, unknown>;
    delete raw.scoredQuestions;
    const restored = parseGame(JSON.stringify(raw), NOW);
    assert.notEqual(restored, null);
    assert.deepEqual(restored?.scoredQuestions, [
      { roundId: 1, questionIndex: 0 },
    ]);
  });
});

describe('TET-05 resumeGame (live fix: never resume a finished game)', () => {
  it('resumes a saved game in progress with the same setup', () => {
    const saved = showQuestion(createGame(defaultSetup()));
    assert.equal(resumeGame(saved, defaultSetup()), saved);
  });

  it('starts fresh when the saved game is over', () => {
    const finished = withState({ phase: 'gameOver', scores: { A: 100, B: 0 } });
    const resumed = resumeGame(finished, defaultSetup());
    assert.notEqual(resumed, finished);
    assert.equal(resumed.phase, 'ready');
    assert.deepEqual(resumed.scores, { A: 0, B: 0 });
  });

  it('starts fresh when the setup changed or nothing was saved', () => {
    const saved = showQuestion(createGame(defaultSetup()));
    const otherSetup = { ...defaultSetup(), teamA: 'Đội Khác' };
    assert.equal(resumeGame(saved, otherSetup).phase, 'ready');
    assert.equal(resumeGame(null, defaultSetup()).phase, 'ready');
  });
});

describe('TET-05 resetTimerAction (engine)', () => {
  it('resets a running timer to its full length, paused, same phase', () => {
    let state = createGame(defaultSetup());
    state = showQuestion(state);
    state = startTimerAction(state, NOW);
    assert.equal(state.timer.running, true);
    const reset = resetTimerAction(state);
    assert.equal(reset.phase, 'timerRunning');
    assert.equal(reset.timer.running, false);
    assert.equal(reset.timer.remainingMs, reset.timer.durationMs);
    assert.equal(reset.timer.durationMs, 10_000);
  });

  it('refuses outside timerRunning and loses nothing', () => {
    const state = createGame(defaultSetup());
    assert.equal(resetTimerAction(state), state);
    const shown = showQuestion(state);
    assert.equal(resetTimerAction(shown), shown);
  });

  it('the timer can be resumed after a reset', () => {
    let state = createGame(defaultSetup());
    state = showQuestion(state);
    state = startTimerAction(state, NOW);
    state = resetTimerAction(state);
    // Resume is the same action the panel's Space key runs.
    const resumed = applyHostAction(state, 'resumeTimer', NOW + 500);
    assert.equal(resumed.timer.running, true);
    assert.equal(resumed.timer.remainingMs, 10_000);
  });
});

describe('TET-05 resolveShortcut', () => {
  it('Q shows the question only from ready', () => {
    assert.equal(resolveShortcut('q', createGame(defaultSetup())), 'showQuestion');
    assert.equal(resolveShortcut('Q', createGame(defaultSetup())), 'showQuestion');
    assert.equal(resolveShortcut('q', showQuestion(createGame(defaultSetup()))), null);
  });

  it('Space starts, pauses and resumes the timer', () => {
    const ready = createGame(defaultSetup());
    assert.equal(resolveShortcut(' ', ready), null);
    const shown = showQuestion(ready);
    assert.equal(resolveShortcut(' ', shown), 'startTimer');
    const running = startTimerAction(shown, NOW);
    assert.equal(resolveShortcut(' ', running), 'pauseTimer');
    const paused = applyHostAction(running, 'pauseTimer', NOW);
    assert.equal(resolveShortcut(' ', paused), 'resumeTimer');
  });

  it('T resets and E expires the timer only while it runs', () => {
    const running = startTimerAction(showQuestion(createGame(defaultSetup())), NOW);
    assert.equal(resolveShortcut('t', running), 'resetTimer');
    assert.equal(resolveShortcut('e', running), 'expireTimer');
    assert.equal(resolveShortcut('t', createGame(defaultSetup())), null);
    assert.equal(resolveShortcut('e', createGame(defaultSetup())), null);
  });

  it('1/2 buzz in steal rounds and record correct in both-answer rounds', () => {
    const v1 = startTimerAction(showQuestion(createGame(defaultSetup())), NOW);
    assert.equal(resolveShortcut('1', v1), 'buzzA');
    assert.equal(resolveShortcut('2', v1), 'buzzB');
    const v2 = startTimerAction(showQuestion(atRound(2)), NOW);
    assert.equal(resolveShortcut('1', v2), 'recordCorrectA');
    assert.equal(resolveShortcut('2', v2), 'recordCorrectB');
    const v5 = startTimerAction(showQuestion(atRound(5)), NOW);
    assert.equal(resolveShortcut('1', v5), 'recordCorrectA');
    // 3/4 only mean "wrong" in both-answer rounds.
    assert.equal(resolveShortcut('3', v1), null);
    assert.equal(resolveShortcut('3', v2), 'recordWrongA');
    assert.equal(resolveShortcut('4', v2), 'recordWrongB');
    // Nothing to buzz before the timer starts.
    assert.equal(resolveShortcut('1', createGame(defaultSetup())), null);
  });

  it('D/S/X judge the answering team, R/C/U/N follow the flow', () => {
    let state = createGame(defaultSetup());
    state = showQuestion(state);
    state = startTimerAction(state, NOW);
    state = buzz(state, 'A', NOW);
    assert.equal(state.phase, 'answering');
    assert.equal(resolveShortcut('d', state), 'markCorrect');
    assert.equal(resolveShortcut('s', state), 'markWrong');
    assert.equal(resolveShortcut('x', state), 'timeUpAnswer');
    assert.equal(resolveShortcut('r', state), null);
    state = markAnswer(state, 'A', true, NOW);
    assert.equal(resolveShortcut('r', state), null);
    state = revealAnswer(state);
    assert.equal(resolveShortcut('c', state), 'applyScore');
    assert.equal(resolveShortcut('u', state), null);
    state = applyScore(state);
    assert.equal(resolveShortcut('c', state), null);
    assert.equal(resolveShortcut('u', state), 'undoScore');
    assert.equal(resolveShortcut('n', state), 'nextQuestion');
    assert.equal(resolveShortcut('h', state), 'togglePanel');
  });

  it('N advances the round from roundOver', () => {
    let state = scoredV1();
    // Play out the whole round without scoring again.
    while (state.phase !== 'roundOver') {
      state = nextQuestion(state);
      if (state.phase === 'ready') {
        state = showQuestion(state);
        state = startTimerAction(state, NOW);
        state = forceExpireTimer(state, NOW);
        state = revealAnswer(state);
        state = applyScore(state);
      }
    }
    assert.equal(resolveShortcut('n', state), 'nextRound');
    assert.equal(resolveShortcut('c', state), null);
  });

  it('unknown keys and keys in the wrong phase resolve to null', () => {
    const state = createGame(defaultSetup());
    for (const key of ['z', '0', '5', 'Enter', 'Escape', 'ArrowUp']) {
      assert.equal(resolveShortcut(key, state), null, key);
    }
    // H always toggles the panel, even mid-game.
    assert.equal(resolveShortcut('h', state), 'togglePanel');
  });
});

describe('TET-05 applyHostAction', () => {
  it('plays a full V1 question through panel actions only', () => {
    let state = createGame(defaultSetup());
    const run = (action: HostAction) => {
      state = applyHostAction(state, action, NOW);
    };
    run('showQuestion');
    run('startTimer');
    run('buzzA');
    run('markCorrect');
    run('revealAnswer');
    assert.deepEqual(state.pendingScores, [
      { team: 'A', delta: 10, reason: 'Trả lời đúng' },
    ]);
    run('applyScore');
    assert.deepEqual(state.scores, { A: 10, B: 0 });
    assert.equal(state.phase, 'scoring');
    // A double "Chốt điểm" (double click / double keypress) scores once.
    run('applyScore');
    assert.deepEqual(state.scores, { A: 10, B: 0 });
    // Undo restores the pre-score points, then scoring works again.
    run('undoScore');
    assert.deepEqual(state.scores, { A: 0, B: 0 });
    assert.equal(state.phase, 'answerReveal');
    run('applyScore');
    assert.deepEqual(state.scores, { A: 10, B: 0 });
    run('nextQuestion');
    assert.equal(state.questionIndex, 1);
    assert.equal(state.phase, 'ready');
  });

  it('plays a V2 question: 1 correct, 4 wrong, both score independently', () => {
    let state = atRound(2);
    const run = (action: HostAction) => {
      state = applyHostAction(state, action, NOW);
    };
    run('showQuestion');
    run('startTimer');
    run('recordCorrectA');
    assert.equal(state.phase, 'timerRunning');
    run('recordWrongB');
    assert.equal(state.phase, 'answerReveal');
    assert.deepEqual(state.pendingScores, [
      { team: 'A', delta: 20, reason: 'Trả lời đúng' },
    ]);
    run('applyScore');
    assert.deepEqual(state.scores, { A: 20, B: 0 });
  });

  it('a steal round hands the question to the other team on a wrong answer', () => {
    let state = createGame(defaultSetup());
    const run = (action: HostAction) => {
      state = applyHostAction(state, action, NOW);
    };
    run('showQuestion');
    run('startTimer');
    run('buzzA');
    run('markWrong');
    assert.equal(state.phase, 'timerRunning');
    assert.deepEqual(state.failedTeams, ['A']);
    run('buzzB');
    run('markCorrect');
    run('revealAnswer');
    run('applyScore');
    assert.deepEqual(state.scores, { A: 0, B: 10 });
  });

  it('togglePanel leaves the game state untouched', () => {
    const state = createGame(defaultSetup());
    assert.equal(applyHostAction(state, 'togglePanel', NOW), state);
  });

  it('an action in the wrong phase is a no-op (never corrupts the game)', () => {
    const state = createGame(defaultSetup());
    for (const action of [
      'startTimer',
      'pauseTimer',
      'buzzA',
      'markCorrect',
      'revealAnswer',
      'applyScore',
      'undoScore',
      'nextQuestion',
    ] as const) {
      assert.equal(applyHostAction(state, action, NOW), state, action);
    }
  });
});

describe('TET-05 questionStatuses + labels', () => {
  it('marks the current question and scored questions', () => {
    const scored = scoredV1();
    const statuses = questionStatuses(scored);
    assert.equal(statuses.length, 10);
    assert.deepEqual(statuses[0], { index: 0, scored: true, current: true });
    assert.deepEqual(statuses[1], { index: 1, scored: false, current: false });
    const next = nextQuestion(scored);
    const moved = questionStatuses(next);
    assert.deepEqual(moved[0], { index: 0, scored: true, current: false });
    assert.deepEqual(moved[1], { index: 1, scored: false, current: true });
  });

  it('phase and mode labels are Vietnamese and cover every phase/mode', () => {
    const phases: TetGameState['phase'][] = [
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
      const label = phaseLabel(withState({ phase }));
      assert.ok(label.length > 0, phase);
      assert.ok(!label.includes('undefined'), phase);
    }
    for (const roundId of [1, 2, 3, 4, 5]) {
      assert.ok(modeLabel(atRound(roundId)).length > 0, `round ${roundId}`);
    }
    assert.equal(modeLabel(atRound(1)), 'Giành quyền');
    assert.equal(modeLabel(atRound(2)), 'Cả hai trả lời');
    assert.equal(modeLabel(atRound(5)), 'Chung kết cược');
  });

  it('every shortcut in the help list has a distinct key label', () => {
    const keys = HOST_SHORTCUTS.map((entry) => entry.key);
    assert.equal(new Set(keys).size, keys.length);
    for (const entry of HOST_SHORTCUTS) {
      assert.ok(entry.key.length > 0);
      assert.ok(entry.label.length > 0);
    }
    // The documented keys must resolve in a state where each one
    // has meaning (Space is the display name for the ' ' key).
    const statesForKey: Record<string, TetGameState> = {
      q: createGame(defaultSetup()),
      ' ': showQuestion(createGame(defaultSetup())),
      t: startTimerAction(showQuestion(createGame(defaultSetup())), NOW),
      e: startTimerAction(showQuestion(createGame(defaultSetup())), NOW),
      '1': startTimerAction(showQuestion(atRound(2)), NOW),
      '3': startTimerAction(showQuestion(atRound(2)), NOW),
      d: buzz(startTimerAction(showQuestion(createGame(defaultSetup())), NOW), 'A', NOW),
      x: buzz(startTimerAction(showQuestion(createGame(defaultSetup())), NOW), 'A', NOW),
      r: forceExpireTimer(
        startTimerAction(showQuestion(createGame(defaultSetup())), NOW),
        NOW,
      ),
      c: markAnswer(
        buzz(startTimerAction(showQuestion(createGame(defaultSetup())), NOW), 'A', NOW),
        'A',
        true,
        NOW,
      ),
      u: applyScore(
        markAnswer(
          buzz(startTimerAction(showQuestion(createGame(defaultSetup())), NOW), 'A', NOW),
          'A',
          true,
          NOW,
        ),
      ),
      n: applyScore(
        markAnswer(
          buzz(startTimerAction(showQuestion(createGame(defaultSetup())), NOW), 'A', NOW),
          'A',
          true,
          NOW,
        ),
      ),
      h: createGame(defaultSetup()),
    };
    for (const [key, state] of Object.entries(statesForKey)) {
      assert.notEqual(resolveShortcut(key, state), null, `shortcut ${key}`);
    }
  });
});
