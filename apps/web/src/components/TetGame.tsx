'use client';

import { useEffect, useState } from 'react';
import SignIn from './SignIn';
import { TOKEN_KEY } from '../lib/session';
import {
  TET_ROUNDS,
  TET_SETUP_STORAGE_KEY,
  TET_TOTAL_QUESTIONS,
  defaultSetup,
  normalizeSetup,
  parseSetup,
  validateSetup,
  type TetSetup,
} from '../lib/tet/setup';
import styles from './TetGame.module.css';

type Screen = 'loading' | 'signedOut' | 'welcome' | 'setup' | 'ready';

function Rules() {
  return (
    <section
      aria-label="Luật chơi"
      className={`${styles.card} mx-auto w-full max-w-2xl p-6 text-left`}
    >
      <h2 className="text-xl font-bold text-amber-200">Luật chơi — Vua Tiếng Việt</h2>
      <p className="mt-2 text-sm leading-relaxed text-amber-100/90">
        Gameshow tiếng Việt cho 2 đội (mỗi đội 3–5 người) và 1 MC, chơi
        offline trên 1 laptop nối TV/máy chiếu, khoảng 35–45 phút, tổng
        cộng {TET_TOTAL_QUESTIONS} câu hỏi. Điểm tối đa theo PRD: 700 điểm.
      </p>
      <ul className="mt-4">
        {TET_ROUNDS.map((round) => (
          <li key={round.id} className={`${styles.ruleRow} py-3`}>
            <p className="font-semibold text-amber-200">
              Vòng {round.id} — {round.name}
            </p>
            <p className="text-sm text-amber-100/90">
              {round.questionCount} câu × {round.points} điểm, {round.durationSeconds}{' '}
              giây/câu. {round.description}
            </p>
          </li>
        ))}
      </ul>
      <p className="mt-4 text-sm leading-relaxed text-amber-100/90">
        Vòng chung kết: hai đội cược bí mật tối đa bằng số điểm đang có —
        trả lời đúng được cộng điểm cược, sai bị trừ điểm cược, điểm không
        xuống dưới 0. Đội nhiều điểm nhất khi hết câu sẽ lên ngôi Vua
        Tiếng Việt 2027.
      </p>
    </section>
  );
}

/**
 * TET-01 — Welcome → Setup → game lobby for the Tết tab.
 *
 * The tab lives inside the app shell and needs the same sign-in as the
 * other tabs (the `cpc_token` JWT): signed-out visitors get the SignIn
 * form, exactly like the dashboard. The game itself needs no separate
 * player accounts. Setup is saved to localStorage so TET-02's engine
 * can pick it up; the stage UI lands in TET-04, so the "ready" screen
 * is a lobby placeholder for now.
 */
export default function TetGame() {
  const [screen, setScreen] = useState<Screen>('loading');
  const [showRules, setShowRules] = useState(false);
  const [teamA, setTeamA] = useState(defaultSetup().teamA);
  const [teamB, setTeamB] = useState(defaultSetup().teamB);
  const [mcName, setMcName] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [saved, setSaved] = useState<TetSetup>(defaultSetup());

  useEffect(() => {
    const token = window.localStorage.getItem(TOKEN_KEY);
    if (token === null) {
      void Promise.resolve().then(() => setScreen('signedOut'));
      return;
    }
    const stored = parseSetup(window.localStorage.getItem(TET_SETUP_STORAGE_KEY));
    // Defer the state updates out of the effect body (the pattern
    // DashboardHome uses): calling setState synchronously in an effect
    // trips `react-hooks/set-state-in-effect`.
    void Promise.resolve().then(() => {
      if (stored !== null) {
        setSaved(stored);
        setTeamA(stored.teamA);
        setTeamB(stored.teamB);
        setMcName(stored.mcName);
      }
      setScreen('welcome');
    });
  }, []);

  function startSetup() {
    setErrors([]);
    setShowRules(false);
    setScreen('setup');
  }

  function enterGame() {
    const input = { teamA, teamB, mcName };
    const validationErrors = validateSetup(input);
    if (validationErrors.length > 0) {
      setErrors(validationErrors);
      return;
    }
    const setup = normalizeSetup(input);
    window.localStorage.setItem(
      TET_SETUP_STORAGE_KEY,
      JSON.stringify(setup),
    );
    setSaved(setup);
    setErrors([]);
    setScreen('ready');
  }

  if (screen === 'loading') {
    return <p className="text-sm text-text-muted">Loading…</p>;
  }

  if (screen === 'signedOut') {
    return (
      <div className="mx-auto flex max-w-5xl flex-col gap-6">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            Vua Tiếng Việt — Đại Chiến Tết 2027
          </h1>
          <p className="mt-1 text-sm text-text-muted">
            Đăng nhập để mở tab Tết 2027.
          </p>
        </div>
        <SignIn />
      </div>
    );
  }

  return (
    <div className={styles.shell}>
      {screen === 'welcome' && (
        <div className="mx-auto flex max-w-2xl flex-col items-center gap-6 text-center">
          <p aria-hidden="true" className="text-5xl">
            🧧
          </p>
          <h1 className={`${styles.title} text-4xl font-extrabold tracking-tight md:text-5xl`}>
            Vua Tiếng Việt
          </h1>
          <p className="text-xl font-semibold text-amber-100">Đại Chiến Tết 2027</p>
          <p className={`${styles.subtitle} max-w-xl text-sm leading-relaxed md:text-base`}>
            Gameshow tiếng Việt mừng Tết: 2 đội tranh tài qua 5 vòng, 30 câu
            hỏi về từ vựng, thành ngữ, phong tục Tết và câu đố mẹo — đội nào
            nhiều điểm nhất sẽ lên ngôi Vua Tiếng Việt 2027.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <button type="button" className={styles.goldButton} onClick={startSetup}>
              BẮT ĐẦU
            </button>
            <button
              type="button"
              className={styles.ghostButton}
              onClick={() => setShowRules((value) => !value)}
              aria-expanded={showRules}
            >
              {showRules ? 'Ẩn luật chơi' : 'Xem luật chơi'}
            </button>
          </div>
          {showRules && <Rules />}
        </div>
      )}

      {screen === 'setup' && (
        <div className="mx-auto flex w-full max-w-xl flex-col gap-6">
          <div className="text-center">
            <h1 className={`${styles.title} text-3xl font-extrabold tracking-tight`}>
              Thiết lập trận đấu
            </h1>
            <p className={`${styles.subtitle} mt-2 text-sm`}>
              Đặt tên hai đội và MC — có thể để trống để dùng tên mặc định.
            </p>
          </div>
          <div className={`${styles.card} flex flex-col gap-4 p-6`}>
            <div>
              <label className={styles.label} htmlFor="tet-team-a">
                Đội 1
              </label>
              <input
                id="tet-team-a"
                className={styles.input}
                value={teamA}
                onChange={(event) => setTeamA(event.target.value)}
                maxLength={40}
                placeholder="Đội Mâm Ngũ Quả"
              />
            </div>
            <div>
              <label className={styles.label} htmlFor="tet-team-b">
                Đội 2
              </label>
              <input
                id="tet-team-b"
                className={styles.input}
                value={teamB}
                onChange={(event) => setTeamB(event.target.value)}
                maxLength={40}
                placeholder="Đội Bánh Chưng"
              />
            </div>
            <div>
              <label className={styles.label} htmlFor="tet-mc">
                Tên MC (không bắt buộc)
              </label>
              <input
                id="tet-mc"
                className={styles.input}
                value={mcName}
                onChange={(event) => setMcName(event.target.value)}
                maxLength={40}
                placeholder="MC..."
              />
            </div>
            {errors.length > 0 && (
              <ul role="alert" className="flex flex-col gap-1">
                {errors.map((error) => (
                  <li key={error} className={styles.error}>
                    {error}
                  </li>
                ))}
              </ul>
            )}
            <div className="flex flex-wrap gap-3">
              <button type="button" className={styles.goldButton} onClick={enterGame}>
                Vào sân khấu
              </button>
              <button
                type="button"
                className={styles.ghostButton}
                onClick={() => setShowRules((value) => !value)}
                aria-expanded={showRules}
              >
                {showRules ? 'Ẩn luật chơi' : 'Xem luật chơi'}
              </button>
              <button
                type="button"
                className={styles.ghostButton}
                onClick={() => setScreen('welcome')}
              >
                Quay lại
              </button>
            </div>
          </div>
          {showRules && <Rules />}
        </div>
      )}

      {screen === 'ready' && (
        <div className="mx-auto flex w-full max-w-2xl flex-col items-center gap-6 text-center">
          <p aria-hidden="true" className="text-5xl">
            🎉
          </p>
          <h1 className={`${styles.title} text-3xl font-extrabold tracking-tight`}>
            Sẵn sàng lên sân khấu!
          </h1>
          <div className={`${styles.card} w-full p-6`}>
            <div className="flex flex-col gap-4 md:flex-row md:justify-around">
              <div>
                <p className="text-sm text-amber-100/70">Đội 1</p>
                <p className="text-xl font-bold text-amber-200">{saved.teamA}</p>
              </div>
              <p aria-hidden="true" className="text-2xl font-bold text-amber-400">
                VS
              </p>
              <div>
                <p className="text-sm text-amber-100/70">Đội 2</p>
                <p className="text-xl font-bold text-amber-200">{saved.teamB}</p>
              </div>
            </div>
            {saved.mcName !== '' && (
              <p className="mt-4 text-sm text-amber-100/90">MC: {saved.mcName}</p>
            )}
          </div>
          <p className={`${styles.subtitle} max-w-xl text-sm leading-relaxed`}>
            Thiết lập đã lưu — sân khấu, câu hỏi và bảng điều khiển MC sẽ có
            trong các task TET-02 đến TET-05.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <button type="button" className={styles.ghostButton} onClick={startSetup}>
              Chỉnh lại đội
            </button>
            <button
              type="button"
              className={styles.ghostButton}
              onClick={() => setScreen('welcome')}
            >
              Về màn chào mừng
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
