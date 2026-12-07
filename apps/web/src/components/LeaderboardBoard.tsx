'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  currentMonthKey,
  departmentsOf,
  filterByDepartment,
  formatBlackjackBestHand,
  isMonthKey,
  type BlackjackLeaderboardEntry,
  type LeaderboardEntry,
  type LeaderboardTab,
} from '../lib/leaderboard';

/**
 * LB-02 — leaderboard board (PRD §5.3 Screen 5, docs/api-contract.md §1).
 * Rendered by `app/leaderboard/page.tsx` behind a `<Suspense>` boundary.
 *
 * Three tabs — Current Tournament, Monthly, All Time — with filters by
 * tournament, month and department. The global board aggregates points
 * across every completed tournament (`GET /api/leaderboard/global`,
 * `?month=YYYY-MM` for the monthly tab); the tournament tab shows one
 * tournament's final standings (`GET
 * /api/tournaments/:id/leaderboard`). A tournament that has not finished
 * yet has no recorded results, so the tab says so instead of showing a
 * live chip table as if it were final. XB-07 adds a fourth tab,
 * Blackjack (`GET /api/blackjack/leaderboard`): the separate xì rách
 * board, ranked by total profit then wins — poker points never appear
 * there, and blackjack profit never appears on the poker tabs.
 *
 * Auth is the JWT from AUTH-01, read from `localStorage` (`cpc_token`).
 * Sign-in lives on the dashboard (WEB-02); without a token the page
 * shows an honest "sign in" state instead of fake data.
 */

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';
const TOKEN_KEY = 'cpc_token';

interface TournamentOption {
  id: string;
  name: string;
  status: string;
  createdAt: string;
}

interface TournamentBoard {
  tournament: TournamentOption;
  completed: boolean;
  entries: LeaderboardEntry[];
}

interface GlobalBoard {
  scope: 'all-time' | 'monthly';
  month: string | null;
  department: string | null;
  departments: string[];
  entries: LeaderboardEntry[];
}

/** XB-07 — the separate blackjack board (`GET /api/blackjack/leaderboard`). */
interface BlackjackBoard {
  department: string | null;
  departments: string[];
  entries: BlackjackLeaderboardEntry[];
}

type BoardResult =
  | { status: 'ok'; board: TournamentBoard | GlobalBoard | BlackjackBoard; meId: string | null }
  | { status: 'unauthorized' };

async function fetchBoard(
  token: string,
  tab: LeaderboardTab,
  options: { tournamentId: string | null; month: string; department: string | null },
): Promise<BoardResult> {
  const path =
    tab === 'tournament'
      ? `/api/tournaments/${options.tournamentId}/leaderboard`
      : tab === 'blackjack'
        ? `/api/blackjack/leaderboard${
            options.department ? `?department=${encodeURIComponent(options.department)}` : ''
          }`
        : `/api/leaderboard/global${tab === 'monthly' ? `?month=${encodeURIComponent(options.month)}` : ''}${
          options.department
            ? `${tab === 'monthly' ? '&' : '?'}department=${encodeURIComponent(options.department)}`
            : ''
        }`;
  const [boardRes, meRes] = await Promise.all([
    fetch(`${API_URL}${path}`, { headers: { authorization: `Bearer ${token}` } }),
    fetch(`${API_URL}/api/users/me`, { headers: { authorization: `Bearer ${token}` } }),
  ]);
  if (boardRes.status === 401 || meRes.status === 401) {
    return { status: 'unauthorized' };
  }
  if (!boardRes.ok) {
    const body = (await boardRes.json().catch(() => null)) as { error?: string } | null;
    throw new Error(
      body?.error === 'not_found'
        ? 'Tournament not found'
        : body?.error === 'validation_error'
          ? 'That month is not valid — use YYYY-MM'
          : 'Could not load the leaderboard',
    );
  }
  const board = (await boardRes.json()) as TournamentBoard | GlobalBoard | BlackjackBoard;
  const meId = meRes.ok ? ((await meRes.json()) as { id: string }).id : null;
  return { status: 'ok', board, meId };
}

async function fetchTournaments(token: string): Promise<TournamentOption[]> {
  const res = await fetch(`${API_URL}/api/tournaments?limit=100`, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (res.status === 401) throw Object.assign(new Error('unauthorized'), { status: 401 });
  if (!res.ok) throw new Error('Could not load the tournament list');
  const body = (await res.json()) as { tournaments: TournamentOption[] };
  return [...body.tournaments].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

const TAB_LABELS: Record<LeaderboardTab, string> = {
  tournament: 'Current Tournament',
  monthly: 'Monthly Ranking',
  'all-time': 'All Time Ranking',
  blackjack: 'Blackjack',
};

export default function LeaderboardBoard() {
  const [tab, setTab] = useState<LeaderboardTab>('tournament');
  const [tournaments, setTournaments] = useState<TournamentOption[] | null>(null);
  const [selectedTournamentId, setSelectedTournamentId] = useState<string | null>(null);
  const [month, setMonth] = useState(() => currentMonthKey());
  const [department, setDepartment] = useState<string | null>(null);
  const [board, setBoard] = useState<TournamentBoard | GlobalBoard | BlackjackBoard | null>(null);
  const [myId, setMyId] = useState<string | null>(null);
  // `null` = not known yet (first render / loading); `false` = no usable token.
  const [hasToken, setHasToken] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  /**
   * Event-handler path (Refresh / Retry buttons): the caller is a user
   * gesture, so setting state here is fine. The effects below use the
   * pure `fetchBoard` + promise callbacks instead, because the React
   * Compiler forbids calling a setState-containing function from an
   * effect (react-hooks/set-state-in-effect).
   */
  const load = useCallback(
    async (nextTab: LeaderboardTab, tournamentId: string | null, nextMonth: string, nextDepartment: string | null) => {
      const token = window.localStorage.getItem(TOKEN_KEY);
      if (token === null) {
        setHasToken(false);
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const result = await fetchBoard(token, nextTab, {
          tournamentId,
          month: nextMonth,
          department: nextDepartment,
        });
        if (result.status === 'unauthorized') {
          setHasToken(false);
          setBoard(null);
          return;
        }
        setHasToken(true);
        setBoard(result.board);
        if (result.meId !== null) setMyId(result.meId);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not load the leaderboard');
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  // Tournament list (for the tournament filter). All state updates happen
  // inside the promise callbacks — never synchronously in the effect body
  // (react-hooks/set-state-in-effect). A missing token resolves to `null`
  // through the same chain, so there is no synchronous setState here either.
  useEffect(() => {
    let cancelled = false;
    const token = window.localStorage.getItem(TOKEN_KEY);
    const pending: Promise<TournamentOption[] | null> =
      token === null ? Promise.resolve(null) : fetchTournaments(token);
    pending
      .then((list) => {
        if (cancelled) return;
        if (list === null) {
          setHasToken(false);
          setLoading(false);
          return;
        }
        setTournaments(list);
        setSelectedTournamentId(list[0]?.id ?? null);
        // The board effect below loads once the list (and the default
        // selection) lands — no load call here, or the board fetches twice.
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof Error && err.message === 'unauthorized') {
          setHasToken(false);
          setBoard(null);
        } else {
          setError(err instanceof Error ? err.message : 'Could not load the tournament list');
        }
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // Runs once on mount; the board effect below loads once this list lands.
  }, []);

  // Reload the board when the tab, tournament, month or department changes.
  // Same promise-callback pattern as above: `fetchBoard` is pure (no
  // setState inside), every state update happens in `.then()` / `.catch()`
  // / `.finally()`. `'no-tournament'` covers an empty tournament list on
  // the tournament tab — there is nothing to fetch, but loading must still
  // resolve so the page does not spin forever.
  useEffect(() => {
    if (tournaments === null) return;
    let cancelled = false;
    const token = window.localStorage.getItem(TOKEN_KEY);
    const pending: Promise<BoardResult | 'no-tournament' | null> =
      token === null
        ? Promise.resolve(null)
        : tab === 'tournament' && selectedTournamentId === null
          ? Promise.resolve('no-tournament')
          : fetchBoard(token, tab, { tournamentId: selectedTournamentId, month, department });
    pending
      .then((result) => {
        if (cancelled) return;
        if (result === 'no-tournament') {
          setBoard(null);
        } else if (result === null || result.status === 'unauthorized') {
          setHasToken(false);
          setBoard(null);
        } else {
          setHasToken(true);
          setError(null);
          setBoard(result.board);
          if (result.meId !== null) setMyId(result.meId);
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Could not load the leaderboard');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [tab, selectedTournamentId, month, department, tournaments]);

  function changeTab(nextTab: LeaderboardTab) {
    setTab(nextTab);
    setDepartment(null);
    setBoard(null);
    setLoading(true);
  }

  function changeMonth(value: string) {
    // `<input type="month">` yields YYYY-MM or ''; ignore anything else.
    if (value !== '' && !isMonthKey(value)) return;
    setMonth(value === '' ? currentMonthKey() : value);
    setLoading(true);
  }

  function changeDepartment(value: string) {
    setDepartment(value || null);
    setLoading(true);
  }

  function changeTournament(value: string) {
    setSelectedTournamentId(value || null);
    setLoading(true);
  }

  const isTournamentBoard = board !== null && 'tournament' in board;
  const isBlackjackBoard = tab === 'blackjack';
  const departmentOptions =
    board === null
      ? []
      : isTournamentBoard
        ? departmentsOf(board.entries)
        : (board as GlobalBoard | BlackjackBoard).departments;
  // The tournament tab filters client-side (its list is already fetched
  // in full); the global boards filter server-side via `?department=`.
  const entries =
    board === null
      ? []
      : isTournamentBoard
        ? filterByDepartment(board.entries, department)
        : board.entries;

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-4">
      <h1 className="text-2xl font-semibold tracking-tight">Leaderboard</h1>

      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Leaderboard scope">
        {(Object.keys(TAB_LABELS) as LeaderboardTab[]).map((key) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            onClick={() => changeTab(key)}
            className={`rounded-full px-3 py-1 text-sm font-medium ${
              tab === key ? 'bg-primary text-white' : 'bg-surface-raised text-text-muted hover:text-text'
            }`}
          >
            {TAB_LABELS[key]}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        {tab === 'tournament' && (
          <label className="flex items-center gap-2 text-sm text-text-muted">
            Tournament
            <select
              value={selectedTournamentId ?? ''}
              onChange={(event) => changeTournament(event.target.value)}
              className="rounded-md border border-border bg-surface px-2 py-1 text-sm text-text"
            >
              {tournaments === null || tournaments.length === 0 ? (
                <option value="">No tournaments yet</option>
              ) : (
                tournaments.map((tournament) => (
                  <option key={tournament.id} value={tournament.id}>
                    {tournament.name} ({tournament.status})
                  </option>
                ))
              )}
            </select>
          </label>
        )}
        {tab === 'monthly' && (
          <label className="flex items-center gap-2 text-sm text-text-muted">
            Month
            <input
              type="month"
              value={month}
              onChange={(event) => changeMonth(event.target.value)}
              className="rounded-md border border-border bg-surface px-2 py-1 text-sm text-text"
            />
          </label>
        )}
        <label className="flex items-center gap-2 text-sm text-text-muted">
          Department
          <select
            value={department ?? ''}
            onChange={(event) => changeDepartment(event.target.value)}
            className="rounded-md border border-border bg-surface px-2 py-1 text-sm text-text"
          >
            <option value="">All departments</option>
            {departmentOptions.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          onClick={() => void load(tab, selectedTournamentId, month, department)}
          className="rounded-md border border-border bg-surface px-3 py-1 text-sm font-medium hover:bg-surface-raised"
        >
          Refresh
        </button>
      </div>

      {hasToken === false ? (
        <p className="text-sm text-text-muted">
          <a href="/" className="font-medium text-primary-hover hover:underline">
            Sign in on the dashboard
          </a>{' '}
          to view the leaderboard.
        </p>
      ) : loading ? (
        <p className="text-sm text-text-muted">Loading the leaderboard…</p>
      ) : error !== null ? (
        <div>
          <p className="text-sm text-danger">{error}</p>
          <button
            type="button"
            onClick={() => void load(tab, selectedTournamentId, month, department)}
            className="mt-2 rounded-md border border-border bg-surface px-3 py-1 text-sm font-medium hover:bg-surface-raised"
          >
            Retry
          </button>
        </div>
      ) : board === null || entries.length === 0 ? (
        <p className="text-sm text-text-muted">
          {tab === 'tournament' && tournaments !== null && tournaments.length === 0
            ? 'No tournaments yet — the board fills up once a tournament finishes.'
            : isTournamentBoard && !(board as TournamentBoard).completed
              ? 'This tournament hasn’t finished yet — results appear here once it completes.'
              : tab === 'blackjack'
                ? 'No blackjack hands settled yet — play a few hands and the board fills up.'
                : department !== null
                  ? 'Nobody in this department has points on this board yet.'
                  : 'No points awarded yet. Tournament, monthly and all-time standings appear here once tournaments finish.'}
        </p>
      ) : isBlackjackBoard ? (
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-border bg-surface text-text-muted">
                <th className="px-3 py-2 font-medium">Rank</th>
                <th className="px-3 py-2 font-medium">Player</th>
                <th className="px-3 py-2 font-medium">Department</th>
                <th className="tabular px-3 py-2 font-medium">Profit</th>
                <th className="tabular px-3 py-2 font-medium">Hands</th>
                <th className="tabular px-3 py-2 font-medium">Wins</th>
                <th className="tabular px-3 py-2 font-medium">Losses</th>
                <th className="tabular px-3 py-2 font-medium">Pushes</th>
                <th className="tabular px-3 py-2 font-medium">Blackjack</th>
                <th className="tabular px-3 py-2 font-medium">Xì bàn</th>
                <th className="tabular px-3 py-2 font-medium">Ngũ linh</th>
                <th className="tabular px-3 py-2 font-medium">Dealt</th>
                <th className="px-3 py-2 font-medium">Best hand</th>
              </tr>
            </thead>
            <tbody>
              {(entries as BlackjackLeaderboardEntry[]).map((entry) => (
                <tr
                  key={entry.userId}
                  className={`border-b border-border last:border-b-0 ${entry.userId === myId ? 'bg-surface-raised font-medium' : ''}`}
                >
                  <td className="tabular px-3 py-2">{entry.rank}</td>
                  <td className="px-3 py-2">
                    <span className="flex items-center gap-2">
                      {entry.avatarUrl ? (
                        <img
                          src={entry.avatarUrl}
                          alt=""
                          className="h-6 w-6 shrink-0 rounded-full object-cover"
                        />
                      ) : (
                        <span
                          aria-hidden="true"
                          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-surface-raised text-xs font-semibold"
                        >
                          {entry.displayName.charAt(0).toUpperCase()}
                        </span>
                      )}
                      <span>
                        {entry.displayName}
                        {entry.userId === myId && (
                          <span className="ml-2 rounded-full bg-primary/20 px-2 py-0.5 text-xs font-medium text-primary-hover">
                            You
                          </span>
                        )}
                      </span>
                    </span>
                  </td>
                  <td className="px-3 py-2 text-text-muted">{entry.department ?? '—'}</td>
                  <td className="tabular px-3 py-2 font-semibold">
                    {entry.totalProfit > 0 ? `+${entry.totalProfit}` : entry.totalProfit}
                  </td>
                  <td className="tabular px-3 py-2">{entry.totalHands}</td>
                  <td className="tabular px-3 py-2">{entry.totalWins}</td>
                  <td className="tabular px-3 py-2">{entry.totalLosses}</td>
                  <td className="tabular px-3 py-2">{entry.totalPushes}</td>
                  <td className="tabular px-3 py-2">{entry.blackjackCount}</td>
                  <td className="tabular px-3 py-2">{entry.xiBanCount}</td>
                  <td className="tabular px-3 py-2">{entry.fiveCardCount}</td>
                  <td className="tabular px-3 py-2">{entry.handsDealt}</td>
                  <td className="px-3 py-2">{formatBlackjackBestHand(entry.bestHand)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-border bg-surface text-text-muted">
                <th className="px-3 py-2 font-medium">Rank</th>
                <th className="px-3 py-2 font-medium">Player</th>
                <th className="px-3 py-2 font-medium">Department</th>
                <th className="tabular px-3 py-2 font-medium">Points</th>
                {tab !== 'tournament' && <th className="tabular px-3 py-2 font-medium">Tournaments</th>}
                <th className="tabular px-3 py-2 font-medium">Wins</th>
                <th className="tabular px-3 py-2 font-medium">Top 3</th>
                <th className="tabular px-3 py-2 font-medium">Best</th>
              </tr>
            </thead>
            <tbody>
              {(entries as LeaderboardEntry[]).map((entry) => (
                <tr
                  key={entry.userId}
                  className={`border-b border-border last:border-b-0 ${entry.userId === myId ? 'bg-surface-raised font-medium' : ''}`}
                >
                  <td className="tabular px-3 py-2">{entry.rank}</td>
                  <td className="px-3 py-2">
                    <span className="flex items-center gap-2">
                      {entry.avatarUrl ? (
                        <img
                          src={entry.avatarUrl}
                          alt=""
                          className="h-6 w-6 shrink-0 rounded-full object-cover"
                        />
                      ) : (
                        <span
                          aria-hidden="true"
                          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-surface-raised text-xs font-semibold"
                        >
                          {entry.displayName.charAt(0).toUpperCase()}
                        </span>
                      )}
                      <span>
                        {entry.displayName}
                        {entry.userId === myId && (
                          <span className="ml-2 rounded-full bg-primary/20 px-2 py-0.5 text-xs font-medium text-primary-hover">
                            You
                          </span>
                        )}
                      </span>
                    </span>
                  </td>
                  <td className="px-3 py-2 text-text-muted">{entry.department ?? '—'}</td>
                  <td className="tabular px-3 py-2 font-semibold">{entry.totalPoints}</td>
                  {tab !== 'tournament' && <td className="tabular px-3 py-2">{entry.tournaments}</td>}
                  <td className="tabular px-3 py-2">{entry.wins}</td>
                  <td className="tabular px-3 py-2">{entry.top3Finishes}</td>
                  <td className="tabular px-3 py-2">{entry.bestRank === null ? '—' : `#${entry.bestRank}`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
