/**
 * TET-05 — the full MC host panel for the Tết stage.
 *
 * Replaces the interim driver from TET-04. The panel sits *below*
 * the stage in the tab (never on it): everything answer-shaped here
 * is labelled "chỉ MC thấy", and collapsing the panel hides it all.
 * Every button and every keyboard shortcut runs exactly one engine
 * transition through `onTransition` — the component never mutates
 * state itself, so the engine's guards (no double scoring, no
 * scoring before reveal, no re-picking a scored question) apply to
 * the panel too.
 *
 * Shortcuts are resolved by `resolveShortcut` in `lib/tet/host.ts`
 * (see `HOST_SHORTCUTS` for the list the panel shows). The listener
 * ignores keypresses while the MC types in a field, with Ctrl/Cmd/
 * Alt held, and on key repeat.
 */

import { useEffect, useState } from 'react';
import {
  currentRound,
  currentRoundMode,
  designatedTeam,
  placeBet,
  remainingMs,
  selectQuestion,
  type TetGameState,
  type TetTeamId,
} from '../lib/tet/engine';
import {
  HOST_SHORTCUTS,
  applyHostAction,
  modeLabel,
  phaseLabel,
  questionStatuses,
  resolveShortcut,
  teamName,
  zeroBetTeams,
  type HostAction,
} from '../lib/tet/host';
import { getQuestion } from '../lib/tet/questions';
import { countdownSeconds, isAnswerRevealed } from '../lib/tet/stage';
import base from './TetGame.module.css';
import styles from './TetHostControls.module.css';

export interface TetHostControlsProps {
  state: TetGameState;
  /** Wall-clock ms (TetGame's 100 ms tick) for the live countdown. */
  nowMs: number;
  onTransition: (
    fn: (state: TetGameState, now: number) => TetGameState,
  ) => void;
  onLeaveStage: () => void;
}

/**
 * Parse a bet field: an empty (or unparseable) field keeps the
 * team's current bet instead of zeroing it.
 */
function betValue(input: string, currentBet: number): number {
  if (input.trim() === '') return currentBet;
  const parsed = Number.parseInt(input, 10);
  return Number.isNaN(parsed) ? currentBet : parsed;
}

export default function TetHostControls({
  state,
  nowMs,
  onTransition,
  onLeaveStage,
}: TetHostControlsProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [betA, setBetA] = useState('');
  const [betB, setBetB] = useState('');
  // QA TET-05 — bets belong to one question only (the engine clears
  // them on every new question), so the fields must clear too: a
  // stale value would show e.g. 280 while "Đã cược" truthfully says
  // 0, and the MC could mistake it for a carried-over bet. Adjusted
  // during render (the React pattern for state derived from props):
  // an effect calling setState synchronously is a lint error here.
  const questionKey = `${state.roundIndex}:${state.questionIndex}`;
  const [betQuestionKey, setBetQuestionKey] = useState(questionKey);
  if (betQuestionKey !== questionKey) {
    setBetQuestionKey(questionKey);
    setBetA('');
    setBetB('');
  }
  // Two-step confirmation for the destructive actions (kept from
  // the interim panel): `window.confirm` never surfaces in
  // automated/headless browsers and pops a native modal over the
  // projected stage. A second click on the same button confirms.
  const [confirming, setConfirming] = useState<'end' | 'reset' | null>(null);
  const round = currentRound(state);
  const mode = currentRoundMode(state);
  const question = getQuestion(round.id, state.questionIndex);
  const phase = state.phase;
  const statuses = questionStatuses(state);
  const secondsLeft = countdownSeconds(remainingMs(state.timer, nowMs));
  const totalSeconds = Math.max(0, Math.round(state.timer.durationMs / 1000));
  const lastScores = state.scoreLog.slice(-5).reverse();

  function run(action: HostAction) {
    if (action === 'togglePanel') {
      setCollapsed((value) => !value);
      return;
    }
    onTransition((current, now) => applyHostAction(current, action, now));
  }

  // Keyboard shortcuts (TET-05): one listener, re-bound when the
  // game state changes so `resolveShortcut` always sees the current
  // phase/mode.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (target !== null) {
        const tag = target.tagName;
        if (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          target.isContentEditable
        ) {
          return;
        }
      }
      const action = resolveShortcut(event.key, state);
      if (action === null) return;
      // Space would otherwise scroll the page (and activate a
      // focused button on keyup); the panel owns it while the game
      // is on the stage.
      event.preventDefault();
      if (action === 'togglePanel') {
        setCollapsed((value) => !value);
        return;
      }
      onTransition((current, now) => applyHostAction(current, action, now));
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [state, onTransition]);

  function applyBets() {
    // An empty (or unparseable) field keeps the team's current bet:
    // otherwise placing one team's bet would silently zero the
    // other team's bet (e.g. after "cược hết").
    onTransition((current) => {
      let next = current;
      next = placeBet(next, 'A', betValue(betA, current.bets.A));
      next = placeBet(next, 'B', betValue(betB, current.bets.B));
      return next;
    });
  }

  function betAll(team: TetTeamId) {
    // Keep the input in sync with the bet it just placed, so a
    // later "Đặt cược" cannot overwrite it with a stale field.
    if (team === 'A') setBetA(String(state.scores.A));
    else setBetB(String(state.scores.B));
    onTransition((current) => placeBet(current, team, current.scores[team]));
  }

  return (
    <section aria-label="Bảng điều khiển MC" className={`${base.card} mt-4 p-4`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-bold text-amber-200">
          Bảng điều khiển MC
        </h2>
        <button
          type="button"
          className={base.ghostButton}
          onClick={() => setCollapsed((value) => !value)}
          aria-expanded={!collapsed}
        >
          {collapsed ? 'Hiện điều khiển (H)' : 'Ẩn điều khiển (H)'}
        </button>
      </div>

      <p className="mt-2 text-sm text-amber-100/90">
        Vòng {round.id} — {round.name} · {modeLabel(state)} · Câu{' '}
        {state.questionIndex + 1}/{round.questionCount} · {phaseLabel(state)}
        {phase === 'timerRunning' && (
          <>
            {' '}· Đồng hồ: <strong>{secondsLeft}s / {totalSeconds}s</strong>
            {state.timer.running ? '' : ' (tạm dừng)'}
          </>
        )}
        {mode === 'alternate' && phase !== 'ready' && phase !== 'gameOver' && (
          <> · Đội được chỉ định: {teamName(state, designatedTeam(state))}</>
        )}
        {state.answeringTeam !== null && (
          <> · Đang trả lời: {teamName(state, state.answeringTeam)}</>
        )}
      </p>

      {!collapsed && (
        <div className="mt-4 flex flex-col gap-5">
          {/* Question picker: jump to any unscored question in this
              round, before it is shown. Scored questions are done
              and cannot be picked again (the engine refuses too). */}
          <div>
            <h3 className={styles.sectionTitle}>Chọn câu hỏi — vòng {round.id}</h3>
            <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="Chọn câu hỏi">
              {statuses.map((status) => (
                <button
                  key={status.index}
                  type="button"
                  className={`${styles.pickerButton} ${status.current ? styles.pickerCurrent : ''} ${status.scored ? styles.pickerDone : ''}`}
                  disabled={status.scored || status.current || phase !== 'ready'}
                  onClick={() =>
                    onTransition((current) => selectQuestion(current, status.index))
                  }
                  aria-label={`Câu ${status.index + 1}${status.scored ? ' (đã chấm điểm)' : ''}${status.current ? ' (đang chơi)' : ''}`}
                >
                  {status.index + 1}
                  {status.scored ? ' ✓' : ''}
                </button>
              ))}
            </div>
          </div>

          {/* Timer controls */}
          <div>
            <h3 className={styles.sectionTitle}>Đồng hồ</h3>
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                className={base.goldButton}
                disabled={phase !== 'ready'}
                onClick={() => run('showQuestion')}
              >
                Hiện câu hỏi <kbd className={styles.kbd}>Q</kbd>
              </button>
              <button
                type="button"
                className={base.ghostButton}
                disabled={phase !== 'questionVisible'}
                onClick={() => run('startTimer')}
              >
                Bắt đầu đồng hồ <kbd className={styles.kbd}>Space</kbd>
              </button>
              <button
                type="button"
                className={base.ghostButton}
                disabled={phase !== 'timerRunning' || !state.timer.running}
                onClick={() => run('pauseTimer')}
              >
                Tạm dừng <kbd className={styles.kbd}>Space</kbd>
              </button>
              <button
                type="button"
                className={base.ghostButton}
                disabled={phase !== 'timerRunning' || state.timer.running}
                onClick={() => run('resumeTimer')}
              >
                Tiếp tục <kbd className={styles.kbd}>Space</kbd>
              </button>
              <button
                type="button"
                className={base.ghostButton}
                disabled={phase !== 'timerRunning'}
                onClick={() => run('resetTimer')}
              >
                Đặt lại đồng hồ <kbd className={styles.kbd}>T</kbd>
              </button>
              <button
                type="button"
                className={base.ghostButton}
                disabled={phase !== 'timerRunning'}
                onClick={() => run('expireTimer')}
              >
                Hết giờ <kbd className={styles.kbd}>E</kbd>
              </button>
            </div>
          </div>

          {/* Team controls: buzz / assign in steal rounds, per-team
              answers in both-answer rounds. */}
          {(mode === 'buzzSteal' || mode === 'alternate') && (
            <div>
              <h3 className={styles.sectionTitle}>Đội trả lời</h3>
              {state.failedTeams.length > 0 && phase !== 'ready' && (
                <p className="mt-1 text-sm text-amber-100/90">
                  {state.failedTeams.map((team) => teamName(state, team)).join(', ')}{' '}
                  đã trả lời sai — đội còn lại được cướp lượt.
                </p>
              )}
              <div className="mt-2 flex flex-wrap gap-2">
                <button
                  type="button"
                  className={base.ghostButton}
                  disabled={phase !== 'timerRunning'}
                  onClick={() => run('buzzA')}
                >
                  {state.setup.teamA} giành quyền <kbd className={styles.kbd}>1</kbd>
                </button>
                <button
                  type="button"
                  className={base.ghostButton}
                  disabled={phase !== 'timerRunning'}
                  onClick={() => run('buzzB')}
                >
                  {state.setup.teamB} giành quyền <kbd className={styles.kbd}>2</kbd>
                </button>
                <button
                  type="button"
                  className={base.ghostButton}
                  disabled={phase !== 'timerRunning'}
                  onClick={() => run('assignA')}
                >
                  MC chọn {state.setup.teamA}
                </button>
                <button
                  type="button"
                  className={base.ghostButton}
                  disabled={phase !== 'timerRunning'}
                  onClick={() => run('assignB')}
                >
                  MC chọn {state.setup.teamB}
                </button>
              </div>
            </div>
          )}

          {(mode === 'bothAnswer' || mode === 'betting') &&
            phase !== 'roundOver' &&
            phase !== 'gameOver' && (
            <div>
              <h3 className={styles.sectionTitle}>Trả lời từng đội</h3>
              {/* QA TET-05 — a V5 bet belongs to one question only:
                  warn while the question is live so the MC knows a
                  team with no bet scores 0 even when it answers
                  correctly, instead of finding out at scoring time. */}
              {zeroBetTeams(state).length > 0 && (
                <p className="mt-1 text-sm font-semibold text-amber-200">
                  {zeroBetTeams(state).map((team) => teamName(state, team)).join(', ')}{' '}
                  chưa đặt cược câu này — trả lời đúng cũng được 0 điểm.
                </p>
              )}
              <p className="mt-1 text-sm text-amber-100/90">
                {state.answers.A !== undefined
                  ? `${state.setup.teamA}: đã trả lời. `
                  : `${state.setup.teamA}: chưa trả lời. `}
                {state.answers.B !== undefined
                  ? `${state.setup.teamB}: đã trả lời.`
                  : `${state.setup.teamB}: chưa trả lời.`}
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <button
                  type="button"
                  className={base.ghostButton}
                  disabled={phase !== 'timerRunning'}
                  onClick={() => run('recordCorrectA')}
                >
                  {state.setup.teamA} đúng <kbd className={styles.kbd}>1</kbd>
                </button>
                <button
                  type="button"
                  className={base.ghostButton}
                  disabled={phase !== 'timerRunning'}
                  onClick={() => run('recordWrongA')}
                >
                  {state.setup.teamA} sai <kbd className={styles.kbd}>3</kbd>
                </button>
                <button
                  type="button"
                  className={base.ghostButton}
                  disabled={phase !== 'timerRunning'}
                  onClick={() => run('recordCorrectB')}
                >
                  {state.setup.teamB} đúng <kbd className={styles.kbd}>2</kbd>
                </button>
                <button
                  type="button"
                  className={base.ghostButton}
                  disabled={phase !== 'timerRunning'}
                  onClick={() => run('recordWrongB')}
                >
                  {state.setup.teamB} sai <kbd className={styles.kbd}>4</kbd>
                </button>
              </div>
            </div>
          )}

          {/* Judging + scoring */}
          <div>
            <h3 className={styles.sectionTitle}>Chấm điểm</h3>
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                className={base.goldButton}
                disabled={phase !== 'answering' || state.answeringTeam === null}
                onClick={() => run('markCorrect')}
              >
                Trả lời đúng <kbd className={styles.kbd}>D</kbd>
              </button>
              <button
                type="button"
                className={base.ghostButton}
                disabled={phase !== 'answering' || state.answeringTeam === null}
                onClick={() => run('markWrong')}
              >
                Trả lời sai <kbd className={styles.kbd}>S</kbd>
              </button>
              <button
                type="button"
                className={base.ghostButton}
                disabled={phase !== 'answering'}
                onClick={() => run('timeUpAnswer')}
              >
                Hết giờ trả lời <kbd className={styles.kbd}>X</kbd>
              </button>
              <button
                type="button"
                className={base.goldButton}
                disabled={phase !== 'timeUp'}
                onClick={() => run('revealAnswer')}
              >
                Mở đáp án <kbd className={styles.kbd}>R</kbd>
              </button>
              <button
                type="button"
                className={base.goldButton}
                disabled={phase !== 'answerReveal'}
                onClick={() => run('applyScore')}
              >
                Chốt điểm <kbd className={styles.kbd}>C</kbd>
              </button>
              <button
                type="button"
                className={base.ghostButton}
                disabled={phase !== 'scoring'}
                onClick={() => run('undoScore')}
              >
                Hoàn tác điểm <kbd className={styles.kbd}>U</kbd>
              </button>
              <button
                type="button"
                className={base.goldButton}
                disabled={phase !== 'scoring'}
                onClick={() => run('nextQuestion')}
              >
                Câu tiếp theo <kbd className={styles.kbd}>N</kbd>
              </button>
              <button
                type="button"
                className={base.goldButton}
                disabled={phase !== 'roundOver'}
                onClick={() => run('nextRound')}
              >
                Vòng tiếp theo <kbd className={styles.kbd}>N</kbd>
              </button>
            </div>
            {phase === 'answerReveal' && state.pendingScores.length > 0 && (
              <p className="mt-2 text-sm text-amber-100/90">
                Sẽ chốt:{' '}
                {state.pendingScores
                  .map(
                    (pending) =>
                      `${teamName(state, pending.team)} ${pending.delta >= 0 ? '+' : ''}${pending.delta} (${pending.reason})`,
                  )
                  .join(' · ')}
                {' '}— chưa cộng vào điểm.
              </p>
            )}
            {phase === 'answerReveal' && state.pendingScores.length === 0 && (
              <p className="mt-2 text-sm text-amber-100/90">
                Không đội nào được điểm câu này — bấm “Chốt điểm” để qua câu.
              </p>
            )}
            {phase === 'scoring' && (
              <p className="mt-2 text-sm text-amber-100/90">
                Đã chốt điểm. “Hoàn tác” (U) khôi phục điểm trước khi chốt —
                chỉ được một lần cho câu này.
              </p>
            )}
          </div>

          {/* V5 secret bets — MC only, never on the stage. */}
          {round.id === 5 && phase === 'ready' && (
            <div>
              <h3 className={styles.sectionTitle}>Cược chung kết (chỉ MC thấy)</h3>
              <p className="mt-1 text-sm text-amber-100/90">
                Đã cược: {state.setup.teamA} {state.bets.A} · {state.setup.teamB}{' '}
                {state.bets.B} (tối đa bằng điểm đang có).
              </p>
              {/* QA TET-05 — a bet belongs to one question only: say so
                  where the MC places it, so the next question's fresh
                  bet is expected instead of a surprise 0-point score. */}
              <p className="mt-1 text-sm text-amber-100/90">
                Cược chỉ tính cho câu này — sang câu sau phải đặt cược lại.
              </p>
              <div className="mt-2 flex flex-wrap items-end gap-3">
                <div>
                  <label className={base.label} htmlFor="tet-bet-a">
                    Cược {state.setup.teamA} (đang có {state.scores.A} điểm)
                  </label>
                  <input
                    id="tet-bet-a"
                    className={base.input}
                    type="number"
                    min={0}
                    max={state.scores.A}
                    value={betA}
                    onChange={(event) => setBetA(event.target.value)}
                    placeholder="0"
                  />
                </div>
                <div>
                  <label className={base.label} htmlFor="tet-bet-b">
                    Cược {state.setup.teamB} (đang có {state.scores.B} điểm)
                  </label>
                  <input
                    id="tet-bet-b"
                    className={base.input}
                    type="number"
                    min={0}
                    max={state.scores.B}
                    value={betB}
                    onChange={(event) => setBetB(event.target.value)}
                    placeholder="0"
                  />
                </div>
                <button type="button" className={base.ghostButton} onClick={applyBets}>
                  Đặt cược
                </button>
                <button type="button" className={base.ghostButton} onClick={() => betAll('A')}>
                  {state.setup.teamA} cược hết
                </button>
                <button type="button" className={base.ghostButton} onClick={() => betAll('B')}>
                  {state.setup.teamB} cược hết
                </button>
              </div>
            </div>
          )}

          {/* MC-only answer — never rendered by the stage. */}
          {question !== undefined && (
            <div className={styles.answerBox}>
              <p className="text-sm text-amber-100/90">
                <strong>Chỉ MC thấy:</strong> Đáp án: {question.answer}
                {isAnswerRevealed(phase) ? ` — ${question.explanation}` : ''}
              </p>
            </div>
          )}

          {/* Recent score log, so the MC can check what was scored. */}
          {lastScores.length > 0 && (
            <div>
              <h3 className={styles.sectionTitle}>Điểm vừa chốt</h3>
              <ul className="mt-2 flex flex-col gap-1">
                {lastScores.map((entry, index) => (
                  <li key={`${entry.roundId}-${entry.questionIndex}-${entry.team}-${index}`} className="text-sm text-amber-100/90">
                    V{entry.roundId} câu {entry.questionIndex + 1}:{' '}
                    {teamName(state, entry.team)}{' '}
                    {entry.appliedDelta >= 0 ? '+' : ''}
                    {entry.appliedDelta} ({entry.reason})
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Danger zone */}
          <div>
            <h3 className={styles.sectionTitle}>Kết thúc</h3>
            <div className="mt-2 flex flex-wrap gap-2">
              {confirming === null ? (
                <>
                  <button
                    type="button"
                    className={base.ghostButton}
                    disabled={phase === 'gameOver'}
                    onClick={() => setConfirming('end')}
                  >
                    Kết thúc trận đấu
                  </button>
                  <button type="button" className={base.ghostButton} onClick={() => setConfirming('reset')}>
                    Chơi lại từ đầu
                  </button>
                  <button type="button" className={base.ghostButton} onClick={onLeaveStage}>
                    Về màn sẵn sàng
                  </button>
                </>
              ) : (
                <>
                  <p className="text-sm font-semibold text-amber-200">
                    {confirming === 'end'
                      ? 'Kết thúc trận đấu ngay bây giờ? Điểm hiện tại sẽ được giữ.'
                      : 'Chơi lại từ đầu? Toàn bộ điểm sẽ bị xóa.'}
                  </p>
                  <button
                    type="button"
                    className={base.goldButton}
                    onClick={() => {
                      const target = confirming;
                      setConfirming(null);
                      run(target === 'end' ? 'endGame' : 'resetGame');
                    }}
                  >
                    {confirming === 'end' ? 'Xác nhận kết thúc' : 'Xác nhận chơi lại'}
                  </button>
                  <button
                    type="button"
                    className={base.ghostButton}
                    onClick={() => setConfirming(null)}
                  >
                    Hủy
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Shortcut help */}
          <details className={styles.help}>
            <summary className={styles.sectionTitle}>Phím tắt</summary>
            <ul className="mt-2 flex flex-col gap-1">
              {HOST_SHORTCUTS.map((entry) => (
                <li key={entry.key} className="text-sm text-amber-100/90">
                  <kbd className={styles.kbd}>{entry.key}</kbd> — {entry.label}
                </li>
              ))}
            </ul>
            <p className="mt-2 text-sm text-amber-100/70">
              Phím tắt không hoạt động khi đang gõ trong ô nhập cược.
            </p>
          </details>
        </div>
      )}
    </section>
  );
}
