/**
 * QA TET-05 — independent edge-case checks for the MC host panel
 * (`host.ts`) and its engine transitions (`selectQuestion`,
 * `resetTimerAction`, `resumeGame`, `scoredQuestions`), written
 * against the dev commit `2f0a9c8` without reusing the dev test's
 * cases. Kept as regression tests.
 *
 * Focus: a zero-point scored question can never be re-picked;
 * `selectQuestion` / `resetTimerAction` refuse every wrong phase;
 * jumping clears a V5 bet; `resumeGame` never resumes a finished
 * game; every shortcut resolves only in its phase/mode (including
 * the case-insensitive match and the `3`/`4` wrong-answer keys);
 * double-confirming a score never double-scores; undo restores the
 * exact pre-score total even when a V5 bet was clamped at the 0
 * floor; `questionStatuses` marks scored/current correctly; and an
 * old save without `scoredQuestions` is rebuilt from the log.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyScore,
  buzz,
  createGame,
  currentRound,
  currentRoundMode,
  defaultSetup,
  designatedTeam,
  markAnswer,
  nextQuestion,
  nextRound,
  parseGame,
  placeBet,
  recordAnswer,
  remainingMs,
  resetTimerAction,
  resumeGame,
  revealAnswer,
  selectQuestion,
  serializeGame,
  showQuestion,
  startTimerAction,
  undoLastScore,
  type TetGameState,
  type TetPhase,
} from '../src/lib/tet/engine.ts';
import {
  applyHostAction,
  HOST_SHORTCUTS,
  questionStatuses,
  resolveShortcut,
  zeroBetTeams,
} from '../src/lib/tet/host.ts';

const NOW = 1_000_000;

/** Play the current question so team A scores (or both fail). */
function playCurrent(
  state: TetGameState,
  now: number,
  outcome: 'aCorrect' | 'bothWrong',
): TetGameState {
  let s = showQuestion(state);
  s = startTimerAction(s, now);
  const mode = currentRoundMode(s);
  if (mode === 'buzzSteal' || mode === 'alternate') {
    const team = outcome === 'aCorrect' ? designatedTeam(s) : 'A';
    // In V4 the designated team alternates; buzzing A when B is
    // designated is refused, so use the designated team and let the
    // "bothWrong" path fail twice instead.
    s = buzz(s, team, now);
    s = markAnswer(s, team, outcome === 'aCorrect', now);
    if (outcome === 'bothWrong' && s.phase === 'timerRunning') {
      const other = team === 'A' ? 'B' : 'A';
      s = buzz(s, other, now);
      s = markAnswer(s, other, false, now);
    }
  } else {
    s = recordAnswer(s, 'A', outcome === 'aCorrect', now);
    s = recordAnswer(s, 'B', false, now);
  }
  if (s.phase === 'timeUp') s = revealAnswer(s);
  assert.equal(s.phase, 'answerReveal');
  s = applyScore(s);
  assert.equal(s.phase, 'scoring');
  return s;
}

/** Play whole questions until the game reaches the given round. */
function playToRound(state: TetGameState, targetRound: number): TetGameState {
  let s = state;
  let now = NOW;
  while (s.roundIndex < targetRound) {
    const round = currentRound(s);
    for (let i = 0; i < round.questionCount; i += 1) {
      s = playCurrent(s, now, 'aCorrect');
      now += 1000;
      if (i < round.questionCount - 1) {
        s = nextQuestion(s);
        assert.equal(s.phase, 'ready');
      }
    }
    assert.equal(s.phase, 'scoring');
    s = nextQuestion(s);
    assert.equal(s.phase, 'roundOver');
    s = nextRound(s);
    assert.equal(s.phase, 'ready');
  }
  return s;
}

describe('QA TET-05 — selectQuestion guards', () => {
  it('refuses a question scored with 0 points (both teams wrong)', () => {
    let s = createGame(defaultSetup());
    s = playCurrent(s, NOW, 'bothWrong');
    assert.deepEqual(s.scores, { A: 0, B: 0 });
    assert.equal(s.scoreLog.length, 0);
    // The zero-point question still counts as scored.
    assert.deepEqual(s.scoredQuestions, [{ roundId: 1, questionIndex: 0 }]);
    s = nextQuestion(s);
    assert.equal(s.phase, 'ready');
    assert.equal(s.questionIndex, 1);
    assert.equal(selectQuestion(s, 0), s);
    assert.equal(s.questionIndex, 1);
  });

  it('refuses in every phase except ready, and refuses bad indexes', () => {
    const s0 = createGame(defaultSetup());
    const shown = showQuestion(s0);
    assert.equal(selectQuestion(shown, 3), shown);
    const timed = startTimerAction(shown, NOW);
    assert.equal(selectQuestion(timed, 3), timed);
    const ready = createGame(defaultSetup());
    assert.equal(selectQuestion(ready, -1), ready);
    assert.equal(selectQuestion(ready, 10), ready);
    assert.equal(selectQuestion(ready, 0), ready); // current question
    const jumped = selectQuestion(ready, 4);
    assert.equal(jumped.questionIndex, 4);
    assert.equal(jumped.phase, 'ready');
  });

  it('jumping to another question clears a V5 bet', () => {
    let s = playToRound(createGame(defaultSetup()), 4);
    assert.equal(s.roundIndex, 4);
    assert.ok(s.scores.A > 0);
    s = placeBet(s, 'A', 50);
    assert.equal(s.bets.A, 50);
    s = selectQuestion(s, 2);
    assert.equal(s.questionIndex, 2);
    assert.deepEqual(s.bets, { A: 0, B: 0 });
  });
});

describe('QA TET-05 — resetTimerAction', () => {
  it('restores the full duration, paused, without changing phase', () => {
    let s = createGame(defaultSetup());
    s = showQuestion(s);
    s = startTimerAction(s, NOW);
    const full = currentRound(s).durationSeconds * 1000;
    assert.equal(remainingMs(s.timer, NOW), full);
    s = resetTimerAction(s);
    // Reset while nothing elapsed: still full and paused.
    assert.equal(s.timer.running, false);
    assert.equal(remainingMs(s.timer, NOW), full);
    assert.equal(s.phase, 'timerRunning');
    // Reset after 4s elapsed: back to full.
    s = startTimerAction(s, NOW);
    s = resetTimerAction(s);
    assert.equal(remainingMs(s.timer, NOW + 4000), full);
    assert.equal(s.timer.running, false);
  });

  it('is a no-op outside timerRunning', () => {
    const ready = createGame(defaultSetup());
    assert.equal(resetTimerAction(ready), ready);
    const shown = showQuestion(ready);
    assert.equal(resetTimerAction(shown), shown);
    const s = playCurrent(createGame(defaultSetup()), NOW, 'aCorrect');
    assert.equal(s.phase, 'scoring');
    assert.equal(resetTimerAction(s), s);
  });
});

describe('QA TET-05 — resumeGame', () => {
  it('never resumes a finished game, even with the same setup', () => {
    const setup = defaultSetup();
    let s = createGame(setup);
    // Play all 30 questions to gameOver.
    s = playToRound(s, 4);
    const round = currentRound(s);
    for (let i = 0; i < round.questionCount; i += 1) {
      s = playCurrent(s, NOW + i * 1000, 'aCorrect');
      if (i < round.questionCount - 1) s = nextQuestion(s);
    }
    s = nextQuestion(s);
    assert.equal(s.phase, 'gameOver');
    const resumed = resumeGame(s, setup);
    assert.equal(resumed.phase, 'ready');
    assert.deepEqual(resumed.scores, { A: 0, B: 0 });
    assert.equal(resumed.roundIndex, 0);
  });

  it('resumes an in-progress game with the same setup, fresh otherwise', () => {
    const setup = defaultSetup();
    const s = playCurrent(createGame(setup), NOW, 'aCorrect');
    const resumed = resumeGame(s, setup);
    assert.equal(resumed, s);
    assert.equal(resumeGame(null, setup).phase, 'ready');
    const other = { ...setup, teamA: 'Đội Khác' };
    assert.notEqual(resumeGame(s, other), s);
    assert.equal(resumeGame(s, other).phase, 'ready');
  });
});

describe('QA TET-05 — shortcut gating', () => {
  it('Q / Space / T / E only in their phases', () => {
    const ready = createGame(defaultSetup());
    assert.equal(resolveShortcut('Q', ready), 'showQuestion');
    assert.equal(resolveShortcut('q', ready), 'showQuestion');
    assert.equal(resolveShortcut(' ', ready), null);
    assert.equal(resolveShortcut('T', ready), null);
    assert.equal(resolveShortcut('E', ready), null);
    const shown = showQuestion(ready);
    assert.equal(resolveShortcut('Q', shown), null);
    assert.equal(resolveShortcut(' ', shown), 'startTimer');
    const timed = startTimerAction(shown, NOW);
    assert.equal(resolveShortcut(' ', timed), 'pauseTimer');
    assert.equal(resolveShortcut('T', timed), 'resetTimer');
    assert.equal(resolveShortcut('E', timed), 'expireTimer');
    const paused = applyHostAction(timed, 'pauseTimer', NOW);
    assert.equal(resolveShortcut(' ', paused), 'resumeTimer');
  });

  it('1/2 buzz in steal rounds, record correct in both-answer rounds', () => {
    const v1 = startTimerAction(showQuestion(createGame(defaultSetup())), NOW);
    assert.equal(resolveShortcut('1', v1), 'buzzA');
    assert.equal(resolveShortcut('2', v1), 'buzzB');
    assert.equal(resolveShortcut('3', v1), null);
    assert.equal(resolveShortcut('4', v1), null);
    const v2 = playToRound(createGame(defaultSetup()), 1);
    const v2Timed = startTimerAction(showQuestion(v2), NOW);
    assert.equal(resolveShortcut('1', v2Timed), 'recordCorrectA');
    assert.equal(resolveShortcut('2', v2Timed), 'recordCorrectB');
    assert.equal(resolveShortcut('3', v2Timed), 'recordWrongA');
    assert.equal(resolveShortcut('4', v2Timed), 'recordWrongB');
  });

  it('D/S/X only while answering, R only at timeUp, C/U/N in their phases', () => {
    let s = startTimerAction(showQuestion(createGame(defaultSetup())), NOW);
    assert.equal(resolveShortcut('D', s), null);
    assert.equal(resolveShortcut('S', s), null);
    assert.equal(resolveShortcut('X', s), null);
    assert.equal(resolveShortcut('R', s), null);
    s = buzz(s, 'A', NOW);
    assert.equal(s.phase, 'answering');
    assert.equal(resolveShortcut('D', s), 'markCorrect');
    assert.equal(resolveShortcut('S', s), 'markWrong');
    assert.equal(resolveShortcut('X', s), 'timeUpAnswer');
    assert.equal(resolveShortcut('R', s), null);
    // Wrong answer in V1 gives the other team a steal, then both
    // wrong ends the question at timeUp.
    s = markAnswer(s, 'A', false, NOW);
    s = buzz(s, 'B', NOW);
    s = markAnswer(s, 'B', false, NOW);
    assert.equal(s.phase, 'timeUp');
    assert.equal(resolveShortcut('R', s), 'revealAnswer');
    assert.equal(resolveShortcut('D', s), null);
    s = revealAnswer(s);
    assert.equal(resolveShortcut('C', s), 'applyScore');
    assert.equal(resolveShortcut('U', s), null);
    s = applyScore(s);
    assert.equal(resolveShortcut('U', s), 'undoScore');
    assert.equal(resolveShortcut('N', s), 'nextQuestion');
    assert.equal(resolveShortcut('C', s), null);
  });

  it('H always toggles, unknown keys never fire', () => {
    const s = createGame(defaultSetup());
    assert.equal(resolveShortcut('H', s), 'togglePanel');
    assert.equal(resolveShortcut('h', s), 'togglePanel');
    assert.equal(resolveShortcut('Z', s), null);
    assert.equal(resolveShortcut('Enter', s), null);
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
      const probe = { ...s, phase };
      assert.equal(resolveShortcut('H', probe), 'togglePanel');
    }
  });

  it('applyScore through the panel twice never double-scores', () => {
    let s = playCurrent(createGame(defaultSetup()), NOW, 'aCorrect');
    // playCurrent already applied the score once; drive one more
    // question and confirm twice by hand.
    s = nextQuestion(s);
    s = playCurrent(s, NOW, 'aCorrect');
    const before = { ...s.scores };
    const logLen = s.scoreLog.length;
    const again = applyHostAction(s, 'applyScore', NOW);
    assert.equal(again, s);
    assert.deepEqual(again.scores, before);
    assert.equal(again.scoreLog.length, logLen);
  });

  it('togglePanel leaves the state untouched (same reference)', () => {
    const s = createGame(defaultSetup());
    assert.equal(applyHostAction(s, 'togglePanel', NOW), s);
  });
});

describe('QA TET-05 — undo restores a clamped V5 bet exactly', () => {
  it('bet-all wrong in V5 clamps at 0 and undo restores the full score', () => {
    let s = playToRound(createGame(defaultSetup()), 4);
    const before = s.scores.A;
    assert.ok(before > 0);
    s = placeBet(s, 'A', before); // bet everything
    s = showQuestion(s);
    s = startTimerAction(s, NOW);
    s = recordAnswer(s, 'A', false, NOW);
    s = recordAnswer(s, 'B', false, NOW);
    assert.equal(s.phase, 'answerReveal');
    const logLenBefore = s.scoreLog.length;
    s = applyScore(s);
    assert.equal(s.scores.A, 0);
    const entry = s.scoreLog.find((e) => e.team === 'A' && e.roundId === 5);
    assert.ok(entry);
    assert.equal(entry.delta, -before);
    assert.equal(entry.appliedDelta, -before);
    s = undoLastScore(s);
    assert.equal(s.scores.A, before);
    assert.equal(s.scoreLog.length, logLenBefore);
    assert.equal(
      s.scoredQuestions.filter((e) => e.roundId === 5).length,
      0,
    );
  });
});

describe('QA TET-05 — zeroBetTeams warning (live-fix)', () => {
  it('warns only in round 5 while the question is live and a bet is 0', () => {
    const v1 = startTimerAction(showQuestion(createGame(defaultSetup())), NOW);
    assert.deepEqual(zeroBetTeams(v1), []);
    let s = playToRound(createGame(defaultSetup()), 4);
    assert.deepEqual(zeroBetTeams(s), []); // ready phase: bet box is showing
    s = placeBet(s, 'A', 50);
    s = showQuestion(s);
    assert.deepEqual(zeroBetTeams(s), ['B']); // only B has no bet
    s = startTimerAction(s, NOW);
    assert.deepEqual(zeroBetTeams(s), ['B']);
    s = placeBet(s, 'B', 10); // no-op: bets only in ready phase
    assert.deepEqual(zeroBetTeams(s), ['B']);
    // Both bet: no warning.
    let both = playToRound(createGame(defaultSetup()), 4);
    both = placeBet(both, 'A', 50);
    both = placeBet(both, 'B', 30);
    both = showQuestion(both);
    assert.deepEqual(zeroBetTeams(both), []);
  });

  it('is empty once the question is over, even with no bets', () => {
    let s = playToRound(createGame(defaultSetup()), 4);
    s = playCurrent(s, NOW, 'aCorrect'); // no bets placed: 0 points
    assert.equal(s.phase, 'scoring');
    assert.deepEqual(zeroBetTeams(s), []);
    assert.deepEqual(s.scores, { A: 300, B: 150 });
  });
});

describe('QA TET-05 — questionStatuses and old-save rebuild', () => {
  it('marks the scored question done and the current one current', () => {
    let s = playCurrent(createGame(defaultSetup()), NOW, 'aCorrect');
    s = nextQuestion(s);
    const statuses = questionStatuses(s);
    assert.equal(statuses.length, 10);
    assert.equal(statuses[0].scored, true);
    assert.equal(statuses[0].current, false);
    assert.equal(statuses[1].scored, false);
    assert.equal(statuses[1].current, true);
    assert.equal(statuses[2].scored, false);
  });

  it('an old save without scoredQuestions is rebuilt from the log', () => {
    const s = playCurrent(createGame(defaultSetup()), NOW, 'aCorrect');
    const raw = JSON.parse(serializeGame(s)) as Record<string, unknown>;
    delete raw.scoredQuestions;
    const parsed = parseGame(JSON.stringify(raw), NOW);
    assert.ok(parsed);
    assert.deepEqual(parsed.scoredQuestions, [
      { roundId: 1, questionIndex: 0 },
    ]);
    // A zero-point question has no log entries, so an old save
    // cannot rebuild it — documented limitation, stays re-pickable.
    const z = playCurrent(createGame(defaultSetup()), NOW, 'bothWrong');
    const rawZ = JSON.parse(serializeGame(z)) as Record<string, unknown>;
    delete rawZ.scoredQuestions;
    const parsedZ = parseGame(JSON.stringify(rawZ), NOW);
    assert.ok(parsedZ);
    assert.deepEqual(parsedZ.scoredQuestions, []);
  });

  it('HOST_SHORTCUTS lists every panel key exactly once', () => {
    const keys = [
      'Q',
      'Space',
      'T',
      'E',
      '1 / 2',
      '3 / 4',
      'D / S',
      'X',
      'R',
      'C',
      'U',
      'N',
      'H',
    ];
    assert.deepEqual(
      HOST_SHORTCUTS.map((h) => h.key),
      keys,
    );
  });
});
