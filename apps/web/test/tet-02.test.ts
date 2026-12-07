/**
 * TET-02 — unit tests for the Tết game engine
 * (`apps/web/src/lib/tet/engine.ts`). Pure functions only: no React,
 * no browser APIs, run with plain `node --test`.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  TET_GAME_STORAGE_KEY,
  applyScore,
  assignAnswering,
  buzz,
  callTimeUp,
  createGame,
  createTimer,
  currentRoundMode,
  designatedTeam,
  endGame,
  expireTimer,
  markAnswer,
  nextQuestion,
  nextRound,
  parseGame,
  pauseTimer,
  pauseTimerAction,
  placeBet,
  questionPoints,
  recordAnswer,
  remainingMs,
  resetGame,
  resumeTimer,
  resumeTimerAction,
  revealAnswer,
  roundMode,
  serializeGame,
  showQuestion,
  startTimer,
  startTimerAction,
  timerExpired,
  undoLastScore,
  type TetGameState,
  type TetTeamId,
} from '../src/lib/tet/engine.ts';
import { TET_ROUNDS, defaultSetup } from '../src/lib/tet/setup.ts';

const NOW = 1_000_000;

function fresh(): TetGameState {
  return createGame(defaultSetup());
}

/** Play the current question with `team` answering correctly. */
function answerCurrentCorrectly(state: TetGameState, team: TetTeamId): TetGameState {
  let s = showQuestion(state);
  s = startTimerAction(s, NOW);
  const mode = currentRoundMode(s);
  if (mode === 'buzzSteal' || mode === 'alternate') {
    const answering = mode === 'alternate' ? designatedTeam(s) : team;
    s = buzz(s, answering, NOW);
    s = markAnswer(s, answering, true, NOW);
  } else {
    s = recordAnswer(s, 'A', team === 'A', NOW);
    s = recordAnswer(s, 'B', team === 'B', NOW);
  }
  s = applyScore(s);
  return s;
}

/** Play every question of the current round; `team` wins them all. */
function playRound(state: TetGameState, team: TetTeamId): TetGameState {
  let s = state;
  const count = TET_ROUNDS[s.roundIndex].questionCount;
  for (let i = 0; i < count; i += 1) {
    s = answerCurrentCorrectly(s, team);
    s = nextQuestion(s);
  }
  return s;
}

/** Play rounds 1-4 fully; returns the state at round 5, phase ready. */
function reachFinalRound(team: TetTeamId): TetGameState {
  let s = fresh();
  for (let round = 0; round < 4; round += 1) {
    s = playRound(s, team);
    assert.equal(s.phase, 'roundOver');
    s = nextRound(s);
  }
  assert.equal(s.roundIndex, 4);
  assert.equal(s.phase, 'ready');
  return s;
}

describe('TET-02 round config', () => {
  it('has the 5 PRD rounds with the right points and durations', () => {
    assert.deepEqual(
      TET_ROUNDS.map((r) => [r.questionCount, r.points, r.durationSeconds]),
      [
        [10, 10, 10],
        [5, 20, 20],
        [5, 20, 20],
        [5, 30, 20],
        [5, 40, 30],
      ],
    );
  });

  it('maps round ids to the right modes', () => {
    assert.equal(roundMode(1), 'buzzSteal');
    assert.equal(roundMode(2), 'bothAnswer');
    assert.equal(roundMode(3), 'buzzSteal');
    assert.equal(roundMode(4), 'alternate');
    assert.equal(roundMode(5), 'betting');
  });

  it('createGame starts ready at round 1 question 1 with zero scores', () => {
    const s = fresh();
    assert.equal(s.phase, 'ready');
    assert.equal(s.roundIndex, 0);
    assert.equal(s.questionIndex, 0);
    assert.deepEqual(s.scores, { A: 0, B: 0 });
    assert.equal(s.winner, null);
    assert.equal(questionPoints(s), 10);
    assert.equal(s.timer.durationMs, 10_000);
    assert.equal(s.timer.running, false);
  });
});

describe('TET-02 state machine happy path', () => {
  it('V1: show -> timer -> buzz -> correct -> score -> next question', () => {
    let s = fresh();
    s = showQuestion(s);
    assert.equal(s.phase, 'questionVisible');
    s = startTimerAction(s, NOW);
    assert.equal(s.phase, 'timerRunning');
    assert.equal(s.timer.running, true);
    s = buzz(s, 'A', NOW + 1000);
    assert.equal(s.phase, 'answering');
    assert.equal(s.answeringTeam, 'A');
    s = markAnswer(s, 'A', true, NOW + 2000);
    assert.equal(s.phase, 'answerReveal');
    assert.deepEqual(s.pendingScores, [
      { team: 'A', delta: 10, reason: 'Trả lời đúng' },
    ]);
    s = applyScore(s);
    assert.equal(s.phase, 'scoring');
    assert.deepEqual(s.scores, { A: 10, B: 0 });
    s = nextQuestion(s);
    assert.equal(s.phase, 'ready');
    assert.equal(s.questionIndex, 1);
    assert.equal(s.scored, false);
  });

  it('refuses to advance before the question is scored', () => {
    let s = fresh();
    assert.equal(nextQuestion(s), s);
    s = showQuestion(s);
    assert.equal(nextQuestion(s), s);
    s = startTimerAction(s, NOW);
    s = buzz(s, 'A', NOW);
    s = markAnswer(s, 'A', true, NOW);
    assert.equal(s.phase, 'answerReveal');
    assert.equal(nextQuestion(s), s);
    s = applyScore(s);
    assert.notEqual(nextQuestion(s), s);
  });

  it('invalid transitions return the state unchanged', () => {
    const s = fresh();
    assert.equal(startTimerAction(s, NOW), s);
    assert.equal(buzz(s, 'A', NOW), s);
    assert.equal(markAnswer(s, 'A', true, NOW), s);
    assert.equal(revealAnswer(s), s);
    assert.equal(applyScore(s), s);
    assert.equal(nextRound(s), s);
    assert.equal(recordAnswer(s, 'A', true, NOW), s);
    assert.equal(placeBet(s, 'A', 10), s);
  });

  it('roundOver -> nextRound starts the next round at question 1', () => {
    let s = fresh();
    s = playRound(s, 'A');
    assert.equal(s.phase, 'roundOver');
    assert.deepEqual(s.scores, { A: 100, B: 0 });
    s = nextRound(s);
    assert.equal(s.phase, 'ready');
    assert.equal(s.roundIndex, 1);
    assert.equal(s.questionIndex, 0);
    assert.equal(s.timer.durationMs, 20_000);
  });
});

describe('TET-02 scoring: no double score, undo', () => {
  it('applyScore is idempotent — a second call changes nothing', () => {
    let s = fresh();
    s = answerCurrentCorrectly(s, 'A');
    assert.equal(s.phase, 'scoring');
    const once = applyScore(s);
    assert.equal(once, s);
    assert.deepEqual(s.scores, { A: 10, B: 0 });
    assert.equal(s.scoreLog.length, 1);
    assert.equal(s.scoreLog[0].appliedDelta, 10);
  });

  it('undoLastScore restores the exact scores and lets the MC re-score', () => {
    let s = reachFinalRound('A');
    // Rounds 1-4 with A winning: 100+100+100+90 = 390 (V4 alternates,
    // so B took 2 of 5 V4 questions), B has 60. Bet 100, answer right.
    assert.deepEqual(s.scores, { A: 390, B: 60 });
    s = placeBet(s, 'A', 100);
    s = showQuestion(s);
    s = startTimerAction(s, NOW);
    s = recordAnswer(s, 'A', true, NOW);
    s = recordAnswer(s, 'B', false, NOW);
    s = applyScore(s);
    assert.deepEqual(s.scores, { A: 490, B: 60 });
    const undone = undoLastScore(s);
    assert.equal(undone.phase, 'answerReveal');
    assert.deepEqual(undone.scores, { A: 390, B: 60 });
    assert.equal(undone.scored, false);
    const rescored = applyScore(undone);
    assert.deepEqual(rescored.scores, { A: 490, B: 60 });
    assert.equal(rescored.scoreLog.length, s.scoreLog.length);
  });

  it('undo with nothing scored changes nothing', () => {
    const s = fresh();
    assert.equal(undoLastScore(s), s);
  });

  it('undo restores a bet lost to the 0 floor exactly', () => {
    let s = reachFinalRound('A');
    // A 390, B 60. A bets 50 and answers wrong: 390 - 50 = 340.
    s = placeBet(s, 'A', 50);
    s = showQuestion(s);
    s = startTimerAction(s, NOW);
    s = recordAnswer(s, 'A', false, NOW);
    s = recordAnswer(s, 'B', true, NOW);
    s = applyScore(s);
    assert.deepEqual(s.scores, { A: 340, B: 60 });
    s = nextQuestion(s);
    // A bets everything (340) and answers wrong: floored at 0.
    s = placeBet(s, 'A', 340);
    s = showQuestion(s);
    s = startTimerAction(s, NOW);
    s = recordAnswer(s, 'A', false, NOW);
    s = recordAnswer(s, 'B', false, NOW);
    s = applyScore(s);
    assert.deepEqual(s.scores, { A: 0, B: 60 });
    const undone = undoLastScore(s);
    assert.deepEqual(undone.scores, { A: 340, B: 60 });
  });
});

describe('TET-02 steal rounds (V1/V3)', () => {
  it('wrong answer hands a fresh timer to the other team', () => {
    let s = fresh();
    s = showQuestion(s);
    s = startTimerAction(s, NOW);
    s = buzz(s, 'A', NOW + 1000);
    s = markAnswer(s, 'A', false, NOW + 2000);
    assert.equal(s.phase, 'timerRunning');
    assert.deepEqual(s.failedTeams, ['A']);
    assert.equal(s.timer.remainingMs, 10_000);
    assert.equal(s.timer.running, true);
    // A cannot buzz again; B can, and scores.
    assert.equal(buzz(s, 'A', NOW + 3000), s);
    s = buzz(s, 'B', NOW + 3000);
    assert.equal(s.answeringTeam, 'B');
    s = markAnswer(s, 'B', true, NOW + 4000);
    s = applyScore(s);
    assert.deepEqual(s.scores, { A: 0, B: 10 });
  });

  it('both teams wrong ends the question with no points', () => {
    let s = fresh();
    s = showQuestion(s);
    s = startTimerAction(s, NOW);
    s = buzz(s, 'A', NOW);
    s = markAnswer(s, 'A', false, NOW);
    s = buzz(s, 'B', NOW);
    s = markAnswer(s, 'B', false, NOW);
    assert.equal(s.phase, 'timeUp');
    s = revealAnswer(s);
    assert.equal(s.phase, 'answerReveal');
    assert.deepEqual(s.pendingScores, []);
    s = applyScore(s);
    assert.deepEqual(s.scores, { A: 0, B: 0 });
    assert.equal(s.scoreLog.length, 0);
  });

  it('timer expiry with no buzz goes to timeUp, then reveal scores nobody', () => {
    let s = fresh();
    s = showQuestion(s);
    s = startTimerAction(s, NOW);
    assert.equal(expireTimer(s, NOW + 9999), s);
    s = expireTimer(s, NOW + 10_000);
    assert.equal(s.phase, 'timeUp');
    s = revealAnswer(s);
    s = applyScore(s);
    assert.deepEqual(s.scores, { A: 0, B: 0 });
  });

  it('answering team stalling hands the steal to the other team', () => {
    let s = fresh();
    s = showQuestion(s);
    s = startTimerAction(s, NOW);
    s = buzz(s, 'A', NOW);
    s = callTimeUp(s, NOW + 5000);
    assert.equal(s.phase, 'timerRunning');
    assert.deepEqual(s.failedTeams, ['A']);
    s = buzz(s, 'B', NOW + 6000);
    s = markAnswer(s, 'B', true, NOW + 7000);
    s = applyScore(s);
    assert.deepEqual(s.scores, { A: 0, B: 10 });
  });

  it('assignAnswering lets the MC pick the answering team', () => {
    let s = fresh();
    s = showQuestion(s);
    s = startTimerAction(s, NOW);
    s = assignAnswering(s, 'B', NOW);
    assert.equal(s.phase, 'answering');
    assert.equal(s.answeringTeam, 'B');
    s = markAnswer(s, 'B', true, NOW);
    s = applyScore(s);
    assert.deepEqual(s.scores, { A: 0, B: 10 });
  });
});

describe('TET-02 both-answer round (V2)', () => {
  function reachRound2(): TetGameState {
    const s = playRound(fresh(), 'A');
    return nextRound(s);
  }

  it('each correct team scores; a wrong team scores nothing', () => {
    let s = reachRound2();
    s = showQuestion(s);
    s = startTimerAction(s, NOW);
    s = recordAnswer(s, 'A', true, NOW);
    assert.equal(s.phase, 'timerRunning');
    s = recordAnswer(s, 'B', false, NOW);
    assert.equal(s.phase, 'answerReveal');
    assert.deepEqual(s.pendingScores, [
      { team: 'A', delta: 20, reason: 'Trả lời đúng' },
    ]);
    s = applyScore(s);
    assert.deepEqual(s.scores, { A: 120, B: 0 });
  });

  it('both correct scores both teams', () => {
    let s = reachRound2();
    s = showQuestion(s);
    s = startTimerAction(s, NOW);
    s = recordAnswer(s, 'A', true, NOW);
    s = recordAnswer(s, 'B', true, NOW);
    s = applyScore(s);
    assert.deepEqual(s.scores, { A: 120, B: 20 });
  });

  it('timer expiry scores only the team that answered correctly in time', () => {
    let s = reachRound2();
    s = showQuestion(s);
    s = startTimerAction(s, NOW);
    s = recordAnswer(s, 'A', true, NOW);
    s = expireTimer(s, NOW + 20_000);
    assert.equal(s.phase, 'timeUp');
    s = revealAnswer(s);
    s = applyScore(s);
    assert.deepEqual(s.scores, { A: 120, B: 0 });
  });
});

describe('TET-02 alternate round (V4)', () => {
  function reachRound4(): TetGameState {
    let s = fresh();
    for (let round = 0; round < 3; round += 1) {
      s = playRound(s, 'A');
      s = nextRound(s);
    }
    return s;
  }

  it('designated team alternates A, B, A... per question', () => {
    let s = reachRound4();
    assert.equal(designatedTeam(s), 'A');
    s = answerCurrentCorrectly(s, 'A');
    s = nextQuestion(s);
    assert.equal(designatedTeam(s), 'B');
  });

  it('only the designated team may buzz; wrong ends the question', () => {
    let s = reachRound4();
    s = showQuestion(s);
    s = startTimerAction(s, NOW);
    assert.equal(buzz(s, 'B', NOW), s);
    s = buzz(s, 'A', NOW);
    s = markAnswer(s, 'A', false, NOW);
    assert.equal(s.phase, 'timeUp');
    s = revealAnswer(s);
    s = applyScore(s);
    assert.deepEqual(s.scores, { A: 300, B: 0 });
  });
});

describe('TET-02 final round betting (V5)', () => {
  it('placeBet clamps to the team score and only works in round 5 ready', () => {
    let s = reachFinalRound('A');
    assert.deepEqual(s.scores, { A: 390, B: 60 });
    s = placeBet(s, 'A', 9999);
    assert.equal(s.bets.A, 390);
    s = placeBet(s, 'A', -5);
    assert.equal(s.bets.A, 0);
    s = placeBet(s, 'B', 9999);
    assert.equal(s.bets.B, 60);
    s = placeBet(s, 'A', 100);
    assert.equal(s.bets.A, 100);
    s = showQuestion(s);
    assert.equal(placeBet(s, 'A', 50), s);
  });

  it('correct adds the bet, wrong subtracts it, score never goes below 0', () => {
    let s = reachFinalRound('A');
    s = placeBet(s, 'A', 200);
    s = showQuestion(s);
    s = startTimerAction(s, NOW);
    s = recordAnswer(s, 'A', true, NOW);
    s = recordAnswer(s, 'B', false, NOW);
    s = applyScore(s);
    assert.deepEqual(s.scores, { A: 590, B: 60 });
    s = nextQuestion(s);
    s = placeBet(s, 'A', 590);
    s = showQuestion(s);
    s = startTimerAction(s, NOW);
    s = recordAnswer(s, 'A', false, NOW);
    s = recordAnswer(s, 'B', false, NOW);
    s = applyScore(s);
    assert.deepEqual(s.scores, { A: 0, B: 60 });
  });

  it('a team that never answers loses its bet at reveal', () => {
    let s = reachFinalRound('A');
    s = placeBet(s, 'A', 100);
    s = showQuestion(s);
    s = startTimerAction(s, NOW);
    s = recordAnswer(s, 'A', true, NOW);
    s = expireTimer(s, NOW + 30_000);
    s = revealAnswer(s);
    assert.deepEqual(s.pendingScores, [
      { team: 'A', delta: 100, reason: 'Cược chung kết đúng' },
    ]);
    s = applyScore(s);
    assert.deepEqual(s.scores, { A: 490, B: 60 });
    s = nextQuestion(s);
    // A bets and stays silent: loses it.
    s = placeBet(s, 'A', 100);
    s = showQuestion(s);
    s = startTimerAction(s, NOW);
    s = expireTimer(s, NOW + 30_000);
    s = revealAnswer(s);
    assert.deepEqual(s.pendingScores, [
      { team: 'A', delta: -100, reason: 'Cược chung kết sai' },
    ]);
    s = applyScore(s);
    assert.deepEqual(s.scores, { A: 390, B: 60 });
  });
});

describe('TET-02 timer (timestamp-based)', () => {
  it('remaining time is derived from the wall clock, not ticks', () => {
    const timer = startTimer(createTimer(10), NOW);
    assert.equal(remainingMs(timer, NOW + 4000), 6000);
    assert.equal(remainingMs(timer, NOW + 9999), 1);
    assert.equal(remainingMs(timer, NOW + 10_000), 0);
    assert.equal(remainingMs(timer, NOW + 60_000), 0);
    assert.equal(timerExpired(timer, NOW + 9999), false);
    assert.equal(timerExpired(timer, NOW + 10_000), true);
  });

  it('pause freezes the remaining time; resume continues from it', () => {
    let timer = startTimer(createTimer(10), NOW);
    timer = pauseTimer(timer, NOW + 4000);
    assert.equal(timer.running, false);
    assert.equal(remainingMs(timer, NOW + 9000), 6000);
    timer = resumeTimer(timer, NOW + 9000);
    assert.equal(remainingMs(timer, NOW + 12_000), 3000);
    assert.equal(timerExpired(timer, NOW + 15_000), true);
  });

  it('a big wall-clock jump (tab switch / lag) expires the timer at once', () => {
    const timer = startTimer(createTimer(10), NOW);
    assert.equal(timerExpired(timer, NOW + 3_600_000), true);
    assert.equal(remainingMs(timer, NOW + 3_600_000), 0);
  });

  it('engine pause/resume actions only work while the timer runs', () => {
    let s = fresh();
    s = showQuestion(s);
    s = startTimerAction(s, NOW);
    s = pauseTimerAction(s, NOW + 3000);
    assert.equal(s.timer.remainingMs, 7000);
    assert.equal(s.timer.running, false);
    s = resumeTimerAction(s, NOW + 8000);
    assert.equal(s.timer.running, true);
    assert.equal(remainingMs(s.timer, NOW + 10_000), 5000);
  });
});

describe('TET-02 full game and game over', () => {
  it('playing all 30 questions ends the game with the right winner', () => {
    let s = fresh();
    for (let round = 0; round < 5; round += 1) {
      s = playRound(s, 'A');
      if (round < 4) {
        s = nextRound(s);
      }
    }
    assert.equal(s.phase, 'gameOver');
    assert.equal(s.winner, 'A');
    // A wins every question it answers: V1 100 + V2 100 + V3 100 + V4
    // 90 (the designated team alternates, so B takes 2 of 5 V4
    // questions: 2×30 = 60) + V5 0 (no bets placed).
    assert.deepEqual(s.scores, { A: 390, B: 60 });
  });

  it('endGame early computes the winner from the current scores', () => {
    let s = fresh();
    s = answerCurrentCorrectly(s, 'A');
    s = nextQuestion(s);
    s = endGame(s, NOW);
    assert.equal(s.phase, 'gameOver');
    assert.equal(s.winner, 'A');
    assert.equal(endGame(s, NOW), s);
  });

  it('equal scores end in a draw', () => {
    let s = fresh();
    s = answerCurrentCorrectly(s, 'A');
    s = nextQuestion(s);
    s = answerCurrentCorrectly(s, 'B');
    s = nextQuestion(s);
    s = endGame(s, NOW);
    assert.equal(s.winner, 'draw');
  });

  it('resetGame starts over with the same setup', () => {
    let s = fresh();
    s = answerCurrentCorrectly(s, 'A');
    const reset = resetGame(s);
    assert.equal(reset.phase, 'ready');
    assert.deepEqual(reset.scores, { A: 0, B: 0 });
    assert.deepEqual(reset.setup, defaultSetup());
    assert.equal(reset.scoreLog.length, 0);
  });
});

describe('TET-02 persistence (serialize / parse)', () => {
  it('round-trips a mid-game state, including timer and score log', () => {
    let s = fresh();
    s = answerCurrentCorrectly(s, 'A');
    s = nextQuestion(s);
    s = showQuestion(s);
    s = startTimerAction(s, NOW);
    const parsed = parseGame(serializeGame(s), NOW + 2000);
    assert.notEqual(parsed, null);
    assert.equal(parsed?.phase, 'timerRunning');
    assert.equal(parsed?.questionIndex, 1);
    assert.deepEqual(parsed?.scores, { A: 10, B: 0 });
    assert.equal(parsed?.scoreLog.length, 1);
    assert.equal(parsed?.timer.remainingMs, 8000);
    assert.equal(TET_GAME_STORAGE_KEY, 'tet-game-v1');
  });

  it('a deadline that passed while the page was closed shows 0 ms left', () => {
    let s = fresh();
    s = showQuestion(s);
    s = startTimerAction(s, NOW);
    const parsed = parseGame(serializeGame(s), NOW + 60_000);
    assert.notEqual(parsed, null);
    assert.equal(parsed?.timer.remainingMs, 0);
    assert.equal(parsed?.phase, 'timerRunning');
    assert.notEqual(expireTimer(parsed as TetGameState, NOW + 60_000), parsed);
    assert.equal(expireTimer(parsed as TetGameState, NOW + 60_000).phase, 'timeUp');
  });

  it('rejects corrupt, wrong-version and out-of-range saves', () => {
    assert.equal(parseGame('not json'), null);
    assert.equal(parseGame(''), null);
    assert.equal(parseGame('{}'), null);
    assert.equal(parseGame(JSON.stringify({ version: 2 })), null);
    assert.equal(
      parseGame(serializeGame({ ...fresh(), roundIndex: 9 })),
      null,
    );
    assert.equal(
      parseGame(serializeGame({ ...fresh(), phase: 'nope' as never })),
      null,
    );
    assert.equal(
      parseGame(serializeGame({ ...fresh(), scores: { A: -1, B: 0 } })),
      null,
    );
  });
});
