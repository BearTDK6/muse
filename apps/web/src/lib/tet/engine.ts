/**
 * TET-02 — pure game engine for "Vua Tiếng Việt – Đại Chiến Tết 2027"
 * (PRD §4.1, §4.3; issue #80). No React, no browser APIs, no network:
 * the state machine, the timestamp-based timer, scoring and
 * localStorage (de)serialisation live here so they can be unit tested
 * with plain `node --test`. The stage UI (TET-04) and the MC panel
 * (TET-05) drive this engine; this module never touches the DOM.
 *
 * State machine (PRD §4.3):
 *   ready -> questionVisible -> timerRunning -> answering / timeUp
 *   -> answerReveal -> scoring -> ready ... -> roundOver -> ready ...
 *   -> gameOver
 * The engine never advances to the next question before the current
 * one is scored (`nextQuestion` only runs from `scoring`), and a
 * question can never be scored twice (`applyScore` is idempotent via
 * the `scored` flag; `undoLastScore` is the only way back, for the
 * MC panel's undo button in TET-05).
 *
 * Round modes (PRD §4.1):
 *   V1 Khởi động + V3 Đuổi hình bắt chữ — `buzzSteal`: one team buzzes
 *     in; a wrong answer hands the question to the other team (steal)
 *     with a fresh full-length timer; both teams wrong ends the
 *     question with no points.
 *   V2 Xáo chữ — `bothAnswer`: both teams answer independently while
 *     the timer runs; each correct answer scores.
 *   V4 Đấu trí ngày Xuân — `alternate`: the designated answering team
 *     alternates per question (question 1 → A, 2 → B, ...); a wrong
 *     answer ends the question, no steal.
 *   V5 Chung kết — `betting`: both teams secretly bet (0 .. their
 *     current score) in the `ready` phase, then answer like V2;
 *     correct adds the bet, wrong (or no answer) subtracts it, and a
 *     score never drops below 0.
 *
 * Every transition function is pure and total: an invalid transition
 * (wrong phase, wrong round mode, a team that already failed) returns
 * the state unchanged instead of throwing, so the UI can never corrupt
 * a running game by calling actions out of order.
 */

import {
  TET_ROUNDS,
  TET_SETUP_STORAGE_KEY,
  defaultSetup,
  parseSetup,
  type TetSetup,
} from './setup.ts';

export type TetTeamId = 'A' | 'B';

export type TetPhase =
  | 'ready'
  | 'questionVisible'
  | 'timerRunning'
  | 'answering'
  | 'timeUp'
  | 'answerReveal'
  | 'scoring'
  | 'roundOver'
  | 'gameOver';

export type TetRoundMode = 'buzzSteal' | 'bothAnswer' | 'alternate' | 'betting';

export type TetWinner = TetTeamId | 'draw' | null;

/** LocalStorage key for the saved in-progress game (TET-04/05 read it). */
export const TET_GAME_STORAGE_KEY = 'tet-game-v1';

/** The setup key lives in setup.ts; the game key re-uses the same file. */
export { TET_SETUP_STORAGE_KEY };

export interface TetTimerState {
  /** Full length of the current question's timer, in milliseconds. */
  durationMs: number;
  /** Wall-clock deadline while running, `null` while paused/stopped. */
  deadlineMs: number | null;
  /** Milliseconds left when paused/stopped (synced from the deadline). */
  remainingMs: number;
  running: boolean;
}

export interface TetScoreEntry {
  roundId: number;
  questionIndex: number;
  team: TetTeamId;
  /** Nominal delta (e.g. the bet lost); the score itself never goes < 0. */
  delta: number;
  /** Delta actually applied to the score (clamped at the 0 floor). */
  appliedDelta: number;
  reason: string;
}

export interface TetPendingScore {
  team: TetTeamId;
  delta: number;
  reason: string;
}

export interface TetGameState {
  setup: TetSetup;
  /** 0-based index into TET_ROUNDS. */
  roundIndex: number;
  /** 0-based index of the current question within the round. */
  questionIndex: number;
  phase: TetPhase;
  scores: Record<TetTeamId, number>;
  /** Team currently answering (buzzSteal/alternate modes). */
  answeringTeam: TetTeamId | null;
  /** Teams that already answered wrong on this question (steal rounds). */
  failedTeams: TetTeamId[];
  /** Per-team correct/incorrect record for this question. */
  answers: Partial<Record<TetTeamId, boolean>>;
  /** V5 secret bets for this question (0 = no bet). */
  bets: Record<TetTeamId, number>;
  /** Scores waiting to be confirmed by the MC. */
  pendingScores: TetPendingScore[];
  /** True once the current question has been scored. */
  scored: boolean;
  /**
   * Questions that have been scored (round + index), in play order.
   * TET-05: a question with no points (both teams wrong, time up
   * with no answers) leaves no entries in `scoreLog`, so the log
   * alone cannot tell the picker it is done — this list can. The
   * MC can never re-pick a scored question (`selectQuestion`
   * refuses it), so one question is never played twice.
   */
  scoredQuestions: { roundId: number; questionIndex: number }[];
  scoreLog: TetScoreEntry[];
  timer: TetTimerState;
  winner: TetWinner;
}

const PHASES: readonly TetPhase[] = [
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

export const OTHER_TEAM: Record<TetTeamId, TetTeamId> = { A: 'B', B: 'A' };

/** Round mode per round id (PRD §4.1). */
export function roundMode(roundId: number): TetRoundMode {
  switch (roundId) {
    case 1:
    case 3:
      return 'buzzSteal';
    case 2:
      return 'bothAnswer';
    case 4:
      return 'alternate';
    case 5:
      return 'betting';
    default:
      throw new Error(`Unknown Tết round id: ${roundId}`);
  }
}

export function currentRound(state: TetGameState) {
  return TET_ROUNDS[state.roundIndex];
}

export function currentRoundMode(state: TetGameState): TetRoundMode {
  return roundMode(currentRound(state).id);
}

/** Points for one correct answer in the current round. */
export function questionPoints(state: TetGameState): number {
  return currentRound(state).points;
}

export function isLastQuestion(state: TetGameState): boolean {
  return state.questionIndex >= currentRound(state).questionCount - 1;
}

export function isLastRound(state: TetGameState): boolean {
  return state.roundIndex >= TET_ROUNDS.length - 1;
}

/**
 * V4: the team designated to answer this question — alternates A, B,
 * A, B... starting with A on the first question of the round.
 */
export function designatedTeam(state: TetGameState): TetTeamId {
  return state.questionIndex % 2 === 0 ? 'A' : 'B';
}

export function computeWinner(
  scores: Record<TetTeamId, number>,
): TetWinner {
  if (scores.A > scores.B) return 'A';
  if (scores.B > scores.A) return 'B';
  return 'draw';
}

/* ------------------------------------------------------------------ */
/* Timer (timestamp-based: remaining time is derived from the wall    */
/* clock, so lag or switching tabs cannot drift it)                   */
/* ------------------------------------------------------------------ */

export function createTimer(durationSeconds: number): TetTimerState {
  const durationMs = Math.max(0, durationSeconds * 1000);
  return { durationMs, deadlineMs: null, remainingMs: durationMs, running: false };
}

/** Milliseconds left at `now` (wall-clock based while running). */
export function remainingMs(timer: TetTimerState, now: number): number {
  if (timer.running && timer.deadlineMs !== null) {
    return Math.max(0, timer.deadlineMs - now);
  }
  return timer.remainingMs;
}

export function timerExpired(timer: TetTimerState, now: number): boolean {
  return timer.running && timer.deadlineMs !== null && now >= timer.deadlineMs;
}

export function startTimer(timer: TetTimerState, now: number): TetTimerState {
  if (timer.running || timer.remainingMs <= 0) return timer;
  return { ...timer, deadlineMs: now + timer.remainingMs, running: true };
}

export function pauseTimer(timer: TetTimerState, now: number): TetTimerState {
  if (!timer.running) return timer;
  return {
    ...timer,
    deadlineMs: null,
    remainingMs: remainingMs(timer, now),
    running: false,
  };
}

export function resumeTimer(timer: TetTimerState, now: number): TetTimerState {
  if (timer.running || timer.remainingMs <= 0) return timer;
  return { ...timer, deadlineMs: now + timer.remainingMs, running: true };
}

export function resetTimer(timer: TetTimerState): TetTimerState {
  return {
    durationMs: timer.durationMs,
    deadlineMs: null,
    remainingMs: timer.durationMs,
    running: false,
  };
}

/* ------------------------------------------------------------------ */
/* Game state                                                          */
/* ------------------------------------------------------------------ */

function freshQuestionFields(
  state: TetGameState,
  opts: { resetBets: boolean },
): Pick<
  TetGameState,
  | 'answeringTeam'
  | 'failedTeams'
  | 'answers'
  | 'bets'
  | 'pendingScores'
  | 'scored'
  | 'timer'
> {
  return {
    answeringTeam: null,
    failedTeams: [],
    answers: {},
    bets: opts.resetBets ? { A: 0, B: 0 } : state.bets,
    pendingScores: [],
    scored: false,
    timer: createTimer(currentRound(state).durationSeconds),
  };
}

export function createGame(setup: TetSetup): TetGameState {
  const base: TetGameState = {
    setup,
    roundIndex: 0,
    questionIndex: 0,
    phase: 'ready',
    scores: { A: 0, B: 0 },
    answeringTeam: null,
    failedTeams: [],
    answers: {},
    bets: { A: 0, B: 0 },
    pendingScores: [],
    scored: false,
    scoredQuestions: [],
    scoreLog: [],
    timer: createTimer(TET_ROUNDS[0].durationSeconds),
    winner: null,
  };
  return base;
}

/** Show the current question (`ready` -> `questionVisible`). */
export function showQuestion(state: TetGameState): TetGameState {
  if (state.phase !== 'ready') return state;
  return { ...state, ...freshQuestionFields(state, { resetBets: false }), phase: 'questionVisible' };
}

/** Start the question timer (`questionVisible` -> `timerRunning`). */
export function startTimerAction(state: TetGameState, now: number): TetGameState {
  if (state.phase !== 'questionVisible') return state;
  return { ...state, timer: startTimer(state.timer, now), phase: 'timerRunning' };
}

/** Pause the running timer (only in `timerRunning`). */
export function pauseTimerAction(state: TetGameState, now: number): TetGameState {
  if (state.phase !== 'timerRunning') return state;
  return { ...state, timer: pauseTimer(state.timer, now) };
}

/** Resume a paused timer (only in `timerRunning`). */
export function resumeTimerAction(state: TetGameState, now: number): TetGameState {
  if (state.phase !== 'timerRunning') return state;
  return { ...state, timer: resumeTimer(state.timer, now) };
}

function stopTimer(state: TetGameState, now: number): TetTimerState {
  return pauseTimer(state.timer, now);
}

/**
 * Buzz in to answer (`timerRunning` -> `answering`). Only in buzzSteal
 * / alternate rounds; a team that already failed on this question
 * cannot buzz again, and in V4 only the designated team may buzz.
 */
export function buzz(state: TetGameState, team: TetTeamId, now: number): TetGameState {
  if (state.phase !== 'timerRunning') return state;
  const mode = currentRoundMode(state);
  if (mode !== 'buzzSteal' && mode !== 'alternate') return state;
  if (state.failedTeams.includes(team)) return state;
  if (mode === 'alternate' && designatedTeam(state) !== team) return state;
  return {
    ...state,
    answeringTeam: team,
    timer: stopTimer(state, now),
    phase: 'answering',
  };
}

/**
 * MC picks the answering team directly (`timerRunning` -> `answering`,
 * TET-05 "chọn đội được trả lời"). Same guards as `buzz`, minus the
 * V4 designated-team rule — the MC may override the rotation.
 */
export function assignAnswering(
  state: TetGameState,
  team: TetTeamId,
  now: number,
): TetGameState {
  if (state.phase !== 'timerRunning') return state;
  const mode = currentRoundMode(state);
  if (mode !== 'buzzSteal' && mode !== 'alternate') return state;
  if (state.failedTeams.includes(team)) return state;
  return {
    ...state,
    answeringTeam: team,
    timer: stopTimer(state, now),
    phase: 'answering',
  };
}

/**
 * Pending scores from per-team answers, for the modes where both
 * teams answer independently (V2/V5): correct answers score, and in
 * V5 a wrong or missing answer loses the team's bet.
 */
function pendingScoresForAnswers(
  state: TetGameState,
  answers: Partial<Record<TetTeamId, boolean>>,
): TetPendingScore[] {
  const mode = currentRoundMode(state);
  const pendingScores: TetPendingScore[] = [];
  if (mode === 'bothAnswer') {
    for (const team of ['A', 'B'] as const) {
      if (answers[team] === true) {
        pendingScores.push({
          team,
          delta: questionPoints(state),
          reason: 'Trả lời đúng',
        });
      }
    }
  } else if (mode === 'betting') {
    for (const team of ['A', 'B'] as const) {
      const bet = state.bets[team];
      if (bet <= 0) continue;
      if (answers[team] === true) {
        pendingScores.push({ team, delta: bet, reason: 'Cược chung kết đúng' });
      } else {
        pendingScores.push({ team, delta: -bet, reason: 'Cược chung kết sai' });
      }
    }
  }
  return pendingScores;
}
/**
 * Record one team's answer in bothAnswer / betting rounds
 * (V2/V5). Teams answer independently while the timer runs; once both
 * have answered the question moves straight to `answerReveal`. A team
 * may correct its recorded answer until both have answered.
 */
export function recordAnswer(
  state: TetGameState,
  team: TetTeamId,
  correct: boolean,
  now: number,
): TetGameState {
  if (state.phase !== 'timerRunning') return state;
  const mode = currentRoundMode(state);
  if (mode !== 'bothAnswer' && mode !== 'betting') return state;
  const answers = { ...state.answers, [team]: correct };
  const bothAnswered = answers.A !== undefined && answers.B !== undefined;
  if (!bothAnswered) return { ...state, answers };
  return {
    ...state,
    answers,
    pendingScores: pendingScoresForAnswers(state, answers),
    timer: stopTimer(state, now),
    phase: 'answerReveal',
  };
}

/**
 * MC judges the answering team's answer (`answering` phase, buzzSteal
 * / alternate rounds).
 * - Correct: the answer is revealed with the points pending.
 * - Wrong in a steal round: the other team gets a fresh full-length
 *   timer to steal; the failed team cannot buzz again.
 * - Wrong in V4 (or when both teams already failed): the question
 *   ends with no points (`timeUp`, MC still reveals the answer).
 */
export function markAnswer(
  state: TetGameState,
  team: TetTeamId,
  correct: boolean,
  now: number,
): TetGameState {
  if (state.phase !== 'answering' || state.answeringTeam !== team) return state;
  const mode = currentRoundMode(state);
  const answers = { ...state.answers, [team]: correct };
  if (correct) {
    return {
      ...state,
      answers,
      answeringTeam: null,
      pendingScores: [
        { team, delta: questionPoints(state), reason: 'Trả lời đúng' },
      ],
      timer: stopTimer(state, now),
      phase: 'answerReveal',
    };
  }
  const failedTeams = [...state.failedTeams, team];
  if (mode === 'buzzSteal' && !failedTeams.includes(OTHER_TEAM[team])) {
    // Steal: the other team gets a fresh full-length timer.
    return {
      ...state,
      answers,
      answeringTeam: null,
      failedTeams,
      timer: startTimer(createTimer(currentRound(state).durationSeconds), now),
      phase: 'timerRunning',
    };
  }
  return {
    ...state,
    answers,
    answeringTeam: null,
    failedTeams,
    pendingScores: [],
    timer: stopTimer(state, now),
    phase: 'timeUp',
  };
}

/**
 * The question timer ran out (`timerRunning` -> `timeUp`). Only fires
 * when the deadline really passed — the caller checks `timerExpired`.
 */
export function expireTimer(state: TetGameState, now: number): TetGameState {
  if (state.phase !== 'timerRunning') return state;
  if (!timerExpired(state.timer, now)) return state;
  return {
    ...state,
    timer: pauseTimer(state.timer, now),
    phase: 'timeUp',
  };
}

/**
 * QA TET-04 — MC ends the question timer immediately (`timerRunning`
 * -> `timeUp`). Unlike `expireTimer` (the tick path, which only fires
 * once the deadline has passed), this is the "Hết giờ" button: it
 * forces the expiry even with time left on the clock. Semantics match
 * a natural expiry exactly — answers and pending scores stay as they
 * are, so a half-answered V2/V5 question scores nothing.
 */
export function forceExpireTimer(
  state: TetGameState,
  now: number,
): TetGameState {
  if (state.phase !== 'timerRunning') return state;
  return {
    ...state,
    timer: pauseTimer(state.timer, now),
    phase: 'timeUp',
  };
}

/**
 * The answering team ran out of time without answering (`answering`
 * -> `timeUp`, or back to `timerRunning` for a steal chance). The MC
 * calls this when the answering team stalls; there is no separate
 * answering countdown — the question timer is paused while answering.
 */
export function callTimeUp(state: TetGameState, now: number): TetGameState {
  if (state.phase !== 'answering' || state.answeringTeam === null) return state;
  const team = state.answeringTeam;
  const mode = currentRoundMode(state);
  const answers = { ...state.answers, [team]: false };
  const failedTeams = [...state.failedTeams, team];
  if (mode === 'buzzSteal' && !failedTeams.includes(OTHER_TEAM[team])) {
    return {
      ...state,
      answers,
      answeringTeam: null,
      failedTeams,
      timer: startTimer(createTimer(currentRound(state).durationSeconds), now),
      phase: 'timerRunning',
    };
  }
  return {
    ...state,
    answers,
    answeringTeam: null,
    failedTeams,
    pendingScores: [],
    timer: stopTimer(state, now),
    phase: 'timeUp',
  };
}

/**
 * MC reveals the answer (`timeUp` -> `answerReveal`) and the pending
 * scores are computed from what each team answered:
 * - bothAnswer (V2): every correct team scores the question points.
 * - betting (V5): correct adds the team's bet, wrong or unanswered
 *   subtracts it (a score never drops below 0 — applied at scoring).
 * - buzzSteal / alternate with no correct answer: nobody scores.
 */
export function revealAnswer(state: TetGameState): TetGameState {
  if (state.phase !== 'timeUp') return state;
  return {
    ...state,
    pendingScores: pendingScoresForAnswers(state, state.answers),
    phase: 'answerReveal',
  };
}

/**
 * MC confirms the result (`answerReveal` -> `scoring`). Applies every
 * pending score exactly once — calling it again changes nothing
 * (idempotent), so a double click can never double-score a question.
 * Negative deltas are clamped so a score never drops below 0; the
 * clamped value is what `undoLastScore` restores.
 */
export function applyScore(state: TetGameState): TetGameState {
  if (state.phase !== 'answerReveal' || state.scored) return state;
  const scores = { ...state.scores };
  const scoreLog = [...state.scoreLog];
  for (const pending of state.pendingScores) {
    const before = scores[pending.team];
    const after = Math.max(0, before + pending.delta);
    scores[pending.team] = after;
    scoreLog.push({
      roundId: currentRound(state).id,
      questionIndex: state.questionIndex,
      team: pending.team,
      delta: pending.delta,
      appliedDelta: after - before,
      reason: pending.reason,
    });
  }
  // The question counts as scored even when nobody earned points
  // (no log entries) — otherwise the picker would offer it again.
  const scoredQuestions = [
    ...state.scoredQuestions,
    { roundId: currentRound(state).id, questionIndex: state.questionIndex },
  ];
  return { ...state, scores, scoreLog, scored: true, scoredQuestions, phase: 'scoring' };
}

/**
 * Undo the last confirmed score (`scoring` -> `answerReveal`, TET-05).
 * Only the score just applied for the current question can be undone;
 * scores are restored exactly (the log stores the clamped delta).
 */
export function undoLastScore(state: TetGameState): TetGameState {
  if (state.phase !== 'scoring' || !state.scored) return state;
  const roundId = currentRound(state).id;
  const questionIndex = state.questionIndex;
  const group = state.scoreLog.filter(
    (entry) => entry.roundId === roundId && entry.questionIndex === questionIndex,
  );
  if (group.length === 0) return state;
  const scores = { ...state.scores };
  for (const entry of group) {
    scores[entry.team] -= entry.appliedDelta;
  }
  const pendingScores: TetPendingScore[] = group.map((entry) => ({
    team: entry.team,
    delta: entry.delta,
    reason: entry.reason,
  }));
  return {
    ...state,
    scores,
    scoreLog: state.scoreLog.filter(
      (entry) => !(entry.roundId === roundId && entry.questionIndex === questionIndex),
    ),
    // The question is un-scored again: it leaves the scored list
    // so the MC can re-confirm it, but the picker still cannot
    // jump away and back to replay it mid-question.
    scoredQuestions: state.scoredQuestions.filter(
      (entry) => !(entry.roundId === roundId && entry.questionIndex === questionIndex),
    ),
    pendingScores,
    scored: false,
    phase: 'answerReveal',
  };
}

/**
 * Move to the next question (`scoring` -> `ready` / `roundOver` /
 * `gameOver`). Refuses to run before the current question is scored,
 * so the MC cannot skip past an unconfirmed result.
 */
export function nextQuestion(state: TetGameState): TetGameState {
  if (state.phase !== 'scoring') return state;
  if (isLastQuestion(state)) {
    if (isLastRound(state)) {
      return {
        ...state,
        winner: computeWinner(state.scores),
        timer: resetTimer(state.timer),
        phase: 'gameOver',
      };
    }
    return {
      ...state,
      ...freshQuestionFields(state, { resetBets: true }),
      phase: 'roundOver',
    };
  }
  return {
    ...state,
    ...freshQuestionFields(state, { resetBets: true }),
    questionIndex: state.questionIndex + 1,
    phase: 'ready',
  };
}

/** Start the next round (`roundOver` -> `ready`). */
export function nextRound(state: TetGameState): TetGameState {
  if (state.phase !== 'roundOver') return state;
  const advanced: TetGameState = {
    ...state,
    roundIndex: state.roundIndex + 1,
    questionIndex: 0,
    phase: 'ready',
  };
  return { ...advanced, ...freshQuestionFields(advanced, { resetBets: true }) };
}

/**
 * TET-05 — MC jumps to another question in the current round
 * (`ready` phase only, before the question is shown). A question
 * that already has a score in the log cannot be selected again, so
 * the MC can never re-score a finished question; jumping to the
 * current question is a no-op. Bets are cleared: a V5 bet belongs
 * to the question it was placed for.
 */
export function selectQuestion(
  state: TetGameState,
  questionIndex: number,
): TetGameState {
  if (state.phase !== 'ready') return state;
  const round = currentRound(state);
  if (questionIndex < 0 || questionIndex >= round.questionCount) return state;
  if (questionIndex === state.questionIndex) return state;
  const alreadyScored = state.scoredQuestions.some(
    (entry) =>
      entry.roundId === round.id && entry.questionIndex === questionIndex,
  );
  if (alreadyScored) return state;
  return {
    ...state,
    ...freshQuestionFields(state, { resetBets: true }),
    questionIndex,
  };
}

/**
 * TET-05 — MC resets the running question timer to its full length
 * (`timerRunning` -> `timerRunning`, paused). The MC restarts it
 * with the normal start/resume action; the phase does not change,
 * so a reset can never skip the question or lose the answers.
 */
export function resetTimerAction(state: TetGameState): TetGameState {
  if (state.phase !== 'timerRunning') return state;
  return { ...state, timer: resetTimer(state.timer) };
}

/** MC ends the game early from any phase (TET-05 "kết thúc game"). */
export function endGame(state: TetGameState, now: number): TetGameState {
  if (state.phase === 'gameOver') return state;
  return {
    ...state,
    winner: computeWinner(state.scores),
    timer: pauseTimer(state.timer, now),
    phase: 'gameOver',
  };
}

/**
 * Place a V5 secret bet (only in round 5, only in the `ready` phase,
 * before the question is shown). The bet is clamped to 0 .. the
 * team's current score; betting 0 clears the bet.
 */
export function placeBet(
  state: TetGameState,
  team: TetTeamId,
  amount: number,
): TetGameState {
  if (state.phase !== 'ready') return state;
  if (currentRound(state).id !== 5) return state;
  const clamped = Math.max(0, Math.min(Math.floor(amount), state.scores[team]));
  return { ...state, bets: { ...state.bets, [team]: clamped } };
}

/**
 * Start over with the same setup. The UI must ask the MC to confirm
 * first (TET-05) — this function itself just builds the fresh state.
 */
export function resetGame(state: TetGameState): TetGameState {
  return createGame(state.setup);
}

/**
 * TET-05 (live fix) — decide whether "Bắt đầu trận đấu" resumes a
 * saved game or starts fresh. A saved game is resumed only when it
 * matches this setup *and* is still in progress: a finished game
 * (`gameOver`) is never resumed — reopening it would drop the MC
 * onto the final screen instead of a new game, and the only way out
 * was "Chơi lại từ đầu".
 */
export function resumeGame(
  stored: TetGameState | null,
  setup: TetSetup,
): TetGameState {
  if (
    stored !== null &&
    stored.phase !== 'gameOver' &&
    stored.setup.teamA === setup.teamA &&
    stored.setup.teamB === setup.teamB &&
    stored.setup.mcName === setup.mcName
  ) {
    return stored;
  }
  return createGame(setup);
}

/* ------------------------------------------------------------------ */
/* Persistence (localStorage `tet-game-v1`; refresh restores the game) */
/* ------------------------------------------------------------------ */

interface SerializedGame {
  version: 1;
  setup: TetSetup;
  roundIndex: number;
  questionIndex: number;
  phase: TetPhase;
  scores: Record<TetTeamId, number>;
  answeringTeam: TetTeamId | null;
  failedTeams: TetTeamId[];
  answers: Partial<Record<TetTeamId, boolean>>;
  bets: Record<TetTeamId, number>;
  pendingScores: TetPendingScore[];
  scored: boolean;
  scoredQuestions: { roundId: number; questionIndex: number }[];
  scoreLog: TetScoreEntry[];
  timer: TetTimerState;
  winner: TetWinner;
}

export function serializeGame(state: TetGameState): string {
  const payload: SerializedGame = {
    version: 1,
    setup: state.setup,
    roundIndex: state.roundIndex,
    questionIndex: state.questionIndex,
    phase: state.phase,
    scores: state.scores,
    answeringTeam: state.answeringTeam,
    failedTeams: state.failedTeams,
    answers: state.answers,
    bets: state.bets,
    pendingScores: state.pendingScores,
    scored: state.scored,
    scoredQuestions: state.scoredQuestions,
    scoreLog: state.scoreLog,
    timer: state.timer,
    winner: state.winner,
  };
  return JSON.stringify(payload);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isTeamId(value: unknown): value is TetTeamId {
  return value === 'A' || value === 'B';
}

/**
 * Parse a saved game. Returns `null` for anything malformed so a
 * corrupt entry never crashes the page. `now` (default: `Date.now()`)
 * re-syncs a running timer from its wall-clock deadline — a deadline
 * that passed while the page was closed shows 0 ms left, and the UI
 * then expires it with `expireTimer`.
 */
export function parseGame(raw: unknown, now: number = Date.now()): TetGameState | null {
  if (typeof raw !== 'string' || raw === '') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.version !== 1) return null;
  const setup = parseSetup(JSON.stringify(parsed.setup ?? null));
  if (setup === null) return null;
  if (!isNonNegativeInt(parsed.roundIndex) || parsed.roundIndex >= TET_ROUNDS.length) {
    return null;
  }
  const round = TET_ROUNDS[parsed.roundIndex];
  if (!isNonNegativeInt(parsed.questionIndex) || parsed.questionIndex >= round.questionCount) {
    return null;
  }
  if (typeof parsed.phase !== 'string' || !(PHASES as readonly string[]).includes(parsed.phase)) {
    return null;
  }
  if (
    !isRecord(parsed.scores) ||
    !isNonNegativeInt(parsed.scores.A) ||
    !isNonNegativeInt(parsed.scores.B)
  ) {
    return null;
  }
  if (
    parsed.answeringTeam !== null &&
    !isTeamId(parsed.answeringTeam)
  ) {
    return null;
  }
  if (
    !Array.isArray(parsed.failedTeams) ||
    !parsed.failedTeams.every((team) => isTeamId(team))
  ) {
    return null;
  }
  if (
    !isRecord(parsed.answers) ||
    (parsed.answers.A !== undefined && typeof parsed.answers.A !== 'boolean') ||
    (parsed.answers.B !== undefined && typeof parsed.answers.B !== 'boolean')
  ) {
    return null;
  }
  if (
    !isRecord(parsed.bets) ||
    !isNonNegativeInt(parsed.bets.A) ||
    !isNonNegativeInt(parsed.bets.B)
  ) {
    return null;
  }
  if (!Array.isArray(parsed.pendingScores)) return null;
  if (typeof parsed.scored !== 'boolean') return null;
  if (!Array.isArray(parsed.scoreLog)) return null;
  // TET-05: games saved before this field existed have no scored
  // list — rebuild it from the log so old saves still refuse
  // re-picking scored questions (zero-point questions in an old
  // save stay re-pickable; they were already playable twice there).
  const scoredQuestions: { roundId: number; questionIndex: number }[] =
    Array.isArray(parsed.scoredQuestions) &&
    parsed.scoredQuestions.every(
      (entry) =>
        isRecord(entry) &&
        isNonNegativeInt(entry.roundId) &&
        isNonNegativeInt(entry.questionIndex),
    )
      ? (parsed.scoredQuestions as { roundId: number; questionIndex: number }[])
      : (parsed.scoreLog as TetScoreEntry[]).reduce<
          { roundId: number; questionIndex: number }[]
        >((list, entry) => {
          if (
            isRecord(entry) &&
            isNonNegativeInt(entry.roundId) &&
            isNonNegativeInt(entry.questionIndex) &&
            !list.some(
              (seen) =>
                seen.roundId === entry.roundId &&
                seen.questionIndex === entry.questionIndex,
            )
          ) {
            list.push({
              roundId: entry.roundId,
              questionIndex: entry.questionIndex,
            });
          }
          return list;
        }, []);
  if (!isRecord(parsed.timer)) return null;
  const timer = parsed.timer as Partial<TetTimerState>;
  if (
    !isNonNegativeInt(timer.durationMs) ||
    (timer.deadlineMs !== null && !isNonNegativeInt(timer.deadlineMs)) ||
    !isNonNegativeInt(timer.remainingMs) ||
    typeof timer.running !== 'boolean'
  ) {
    return null;
  }
  if (
    parsed.winner !== null &&
    parsed.winner !== 'draw' &&
    !isTeamId(parsed.winner)
  ) {
    return null;
  }
  const syncedTimer: TetTimerState = {
    durationMs: timer.durationMs as number,
    deadlineMs: timer.deadlineMs as number | null,
    remainingMs: remainingMs(
      timer as TetTimerState,
      now,
    ),
    running: timer.running as boolean,
  };
  return {
    setup,
    roundIndex: parsed.roundIndex,
    questionIndex: parsed.questionIndex,
    phase: parsed.phase as TetPhase,
    scores: { A: parsed.scores.A, B: parsed.scores.B },
    answeringTeam: parsed.answeringTeam as TetTeamId | null,
    failedTeams: parsed.failedTeams as TetTeamId[],
    answers: parsed.answers as Partial<Record<TetTeamId, boolean>>,
    bets: { A: parsed.bets.A, B: parsed.bets.B },
    pendingScores: parsed.pendingScores as TetPendingScore[],
    scored: parsed.scored,
    scoredQuestions,
    scoreLog: parsed.scoreLog as TetScoreEntry[],
    timer: syncedTimer,
    winner: parsed.winner as TetWinner,
  };
}

/** Default setup helper, re-exported for callers that start a game. */
export { defaultSetup };
