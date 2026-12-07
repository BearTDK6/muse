/**
 * TET-04 — interim MC controls for the Tết stage.
 *
 * TEMPORARY: this is the minimal driver that lets the MC play a full
 * game through the stage in TET-04 (the acceptance criteria need a
 * real-browser playthrough). TET-05 replaces it with the full MC panel
 * (keyboard shortcuts, undo, bets UI, collapsible panel that never
 * leaks onto the stage). Nothing in this file renders on the stage
 * itself — it sits *below* the stage, and the answer shown here is
 * labelled "chỉ MC thấy".
 *
 * Every button calls one engine transition (TET-02) through
 * `onTransition`; the component never mutates state itself.
 */

import { useState } from 'react';
import {
  applyScore,
  assignAnswering,
  buzz,
  callTimeUp,
  currentRound,
  currentRoundMode,
  designatedTeam,
  endGame,
  forceExpireTimer,
  markAnswer,
  nextQuestion,
  nextRound,
  pauseTimerAction,
  placeBet,
  recordAnswer,
  resetGame,
  resumeTimerAction,
  revealAnswer,
  showQuestion,
  startTimerAction,
  undoLastScore,
  type TetGameState,
} from '../lib/tet/engine';
import { getQuestion } from '../lib/tet/questions';
import { isAnswerRevealed } from '../lib/tet/stage';
import styles from './TetGame.module.css';

export interface TetHostControlsProps {
  state: TetGameState;
  onTransition: (
    fn: (state: TetGameState, now: number) => TetGameState,
  ) => void;
  onLeaveStage: () => void;
}

export default function TetHostControls({
  state,
  onTransition,
  onLeaveStage,
}: TetHostControlsProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [betA, setBetA] = useState('');
  const [betB, setBetB] = useState('');
  // QA TET-04 — inline two-step confirmation for the destructive
  // actions. The interim panel used `window.confirm`, which never
  // surfaces in automated/headless browsers (auto-dismissed → the
  // buttons silently did nothing) and pops a native modal over the
  // projected stage in production. A second click on the same button
  // confirms; "Hủy" backs out.
  const [confirming, setConfirming] = useState<'end' | 'reset' | null>(null);
  const round = currentRound(state);
  const mode = currentRoundMode(state);
  const question = getQuestion(round.id, state.questionIndex);
  const phase = state.phase;

  function confirmEndGame() {
    setConfirming(null);
    onTransition((current, now) => endGame(current, now));
  }

  function confirmReset() {
    setConfirming(null);
    onTransition((current) => resetGame(current));
  }

  function applyBets() {
    const amountA = Number.parseInt(betA, 10);
    const amountB = Number.parseInt(betB, 10);
    onTransition((current) =>
      placeBet(
        placeBet(
          current,
          'A',
          Number.isNaN(amountA) ? 0 : amountA,
        ),
        'B',
        Number.isNaN(amountB) ? 0 : amountB,
      ),
    );
  }

  return (
    <section aria-label="Điều khiển MC tạm thời" className={`${styles.card} mt-4 p-4`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-bold text-amber-200">
          Điều khiển MC (tạm — TET-05 sẽ thay bằng panel đầy đủ)
        </h2>
        <button
          type="button"
          className={styles.ghostButton}
          onClick={() => setCollapsed((value) => !value)}
          aria-expanded={!collapsed}
        >
          {collapsed ? 'Hiện điều khiển' : 'Ẩn điều khiển'}
        </button>
      </div>

      {!collapsed && (
        <div className="mt-4 flex flex-col gap-4">
          <p className="text-sm text-amber-100/90">
            Vòng {round.id} — {round.name} · Câu {state.questionIndex + 1}/
            {round.questionCount} · Giai đoạn: <strong>{phase}</strong>
            {mode === 'alternate' && phase !== 'ready' && (
              <> · Đội được chỉ định: {teamName(state, designatedTeam(state))}</>
            )}
          </p>

          {question !== undefined && (
            <p className="text-sm text-amber-100/90">
              <strong>Chỉ MC thấy:</strong> Đáp án: {question.answer}
              {isAnswerRevealed(phase) ? ` — ${question.explanation}` : ''}
            </p>
          )}

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={styles.goldButton}
              disabled={phase !== 'ready'}
              onClick={() => onTransition((current) => showQuestion(current))}
            >
              Hiện câu hỏi
            </button>
            <button
              type="button"
              className={styles.ghostButton}
              disabled={phase !== 'questionVisible'}
              onClick={() => onTransition((current, now) => startTimerAction(current, now))}
            >
              Bắt đầu đồng hồ
            </button>
            <button
              type="button"
              className={styles.ghostButton}
              disabled={phase !== 'timerRunning' || !state.timer.running}
              onClick={() => onTransition((current, now) => pauseTimerAction(current, now))}
            >
              Tạm dừng
            </button>
            <button
              type="button"
              className={styles.ghostButton}
              disabled={phase !== 'timerRunning' || state.timer.running}
              onClick={() => onTransition((current, now) => resumeTimerAction(current, now))}
            >
              Tiếp tục
            </button>
            <button
              type="button"
              className={styles.ghostButton}
              disabled={phase !== 'timerRunning'}
              onClick={() => onTransition((current, now) => forceExpireTimer(current, now))}
            >
              Hết giờ
            </button>
          </div>

          {(mode === 'buzzSteal' || mode === 'alternate') && (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className={styles.ghostButton}
                disabled={phase !== 'timerRunning'}
                onClick={() => onTransition((current, now) => buzz(current, 'A', now))}
              >
                {state.setup.teamA} giành quyền
              </button>
              <button
                type="button"
                className={styles.ghostButton}
                disabled={phase !== 'timerRunning'}
                onClick={() => onTransition((current, now) => buzz(current, 'B', now))}
              >
                {state.setup.teamB} giành quyền
              </button>
              <button
                type="button"
                className={styles.ghostButton}
                disabled={phase !== 'timerRunning'}
                onClick={() => onTransition((current, now) => assignAnswering(current, 'A', now))}
              >
                MC chọn {state.setup.teamA}
              </button>
              <button
                type="button"
                className={styles.ghostButton}
                disabled={phase !== 'timerRunning'}
                onClick={() => onTransition((current, now) => assignAnswering(current, 'B', now))}
              >
                MC chọn {state.setup.teamB}
              </button>
            </div>
          )}

          {(mode === 'bothAnswer' || mode === 'betting') && (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className={styles.ghostButton}
                disabled={phase !== 'timerRunning'}
                onClick={() => onTransition((current, now) => recordAnswer(current, 'A', true, now))}
              >
                {state.setup.teamA} đúng
              </button>
              <button
                type="button"
                className={styles.ghostButton}
                disabled={phase !== 'timerRunning'}
                onClick={() => onTransition((current, now) => recordAnswer(current, 'A', false, now))}
              >
                {state.setup.teamA} sai
              </button>
              <button
                type="button"
                className={styles.ghostButton}
                disabled={phase !== 'timerRunning'}
                onClick={() => onTransition((current, now) => recordAnswer(current, 'B', true, now))}
              >
                {state.setup.teamB} đúng
              </button>
              <button
                type="button"
                className={styles.ghostButton}
                disabled={phase !== 'timerRunning'}
                onClick={() => onTransition((current, now) => recordAnswer(current, 'B', false, now))}
              >
                {state.setup.teamB} sai
              </button>
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={styles.goldButton}
              disabled={phase !== 'answering' || state.answeringTeam === null}
              onClick={() =>
                onTransition((current, now) =>
                  markAnswer(current, current.answeringTeam ?? 'A', true, now),
                )
              }
            >
              Trả lời đúng
            </button>
            <button
              type="button"
              className={styles.ghostButton}
              disabled={phase !== 'answering' || state.answeringTeam === null}
              onClick={() =>
                onTransition((current, now) =>
                  markAnswer(current, current.answeringTeam ?? 'A', false, now),
                )
              }
            >
              Trả lời sai
            </button>
            <button
              type="button"
              className={styles.ghostButton}
              disabled={phase !== 'answering'}
              onClick={() => onTransition((current, now) => callTimeUp(current, now))}
            >
              Hết giờ trả lời
            </button>
            <button
              type="button"
              className={styles.goldButton}
              disabled={phase !== 'timeUp'}
              onClick={() => onTransition((current) => revealAnswer(current))}
            >
              Mở đáp án
            </button>
            <button
              type="button"
              className={styles.goldButton}
              disabled={phase !== 'answerReveal'}
              onClick={() => onTransition((current) => applyScore(current))}
            >
              Chốt điểm
            </button>
            <button
              type="button"
              className={styles.ghostButton}
              disabled={phase !== 'scoring'}
              onClick={() => onTransition((current) => undoLastScore(current))}
            >
              Hoàn tác điểm
            </button>
            <button
              type="button"
              className={styles.goldButton}
              disabled={phase !== 'scoring'}
              onClick={() => onTransition((current) => nextQuestion(current))}
            >
              Câu tiếp theo
            </button>
            <button
              type="button"
              className={styles.goldButton}
              disabled={phase !== 'roundOver'}
              onClick={() => onTransition((current) => nextRound(current))}
            >
              Vòng tiếp theo
            </button>
          </div>

          {round.id === 5 && phase === 'ready' && (
            <div className="flex flex-wrap items-end gap-3">
              <div>
                <label className={styles.label} htmlFor="tet-bet-a">
                  Cược {state.setup.teamA} (đang có {state.scores.A} điểm)
                </label>
                <input
                  id="tet-bet-a"
                  className={styles.input}
                  type="number"
                  min={0}
                  max={state.scores.A}
                  value={betA}
                  onChange={(event) => setBetA(event.target.value)}
                  placeholder="0"
                />
              </div>
              <div>
                <label className={styles.label} htmlFor="tet-bet-b">
                  Cược {state.setup.teamB} (đang có {state.scores.B} điểm)
                </label>
                <input
                  id="tet-bet-b"
                  className={styles.input}
                  type="number"
                  min={0}
                  max={state.scores.B}
                  value={betB}
                  onChange={(event) => setBetB(event.target.value)}
                  placeholder="0"
                />
              </div>
              <button type="button" className={styles.ghostButton} onClick={applyBets}>
                Đặt cược
              </button>
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            {confirming === null ? (
              <>
                <button
                  type="button"
                  className={styles.ghostButton}
                  disabled={phase === 'gameOver'}
                  onClick={() => setConfirming('end')}
                >
                  Kết thúc trận đấu
                </button>
                <button type="button" className={styles.ghostButton} onClick={() => setConfirming('reset')}>
                  Chơi lại từ đầu
                </button>
                <button type="button" className={styles.ghostButton} onClick={onLeaveStage}>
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
                  className={styles.goldButton}
                  onClick={confirming === 'end' ? confirmEndGame : confirmReset}
                >
                  {confirming === 'end' ? 'Xác nhận kết thúc' : 'Xác nhận chơi lại'}
                </button>
                <button
                  type="button"
                  className={styles.ghostButton}
                  onClick={() => setConfirming(null)}
                >
                  Hủy
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function teamName(state: TetGameState, team: 'A' | 'B'): string {
  return team === 'A' ? state.setup.teamA : state.setup.teamB;
}
