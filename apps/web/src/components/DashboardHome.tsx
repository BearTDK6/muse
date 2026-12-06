'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import SignIn from './SignIn';
import { tournamentStatusLabel } from '../lib/admin';
import type { LeaderboardEntry } from '../lib/leaderboard';
import {
  TOKEN_KEY,
  displayNameOf,
  myLeaderboardEntry,
  nextTournament,
  recentTournaments,
  type CurrentUser,
  type TournamentSummary,
} from '../lib/session';

/**
 * WEB-02 — dashboard home (PRD §5.3 Screen 1), wired to the real API.
 *
 * Signed out, the page is the sign-in form (WEB-02 added the missing
 * login UI). Signed in, it shows the next tournament, my statistics
 * from the global leaderboard, recent finished tournaments and a
 * leaderboard preview — all fetched with the `cpc_token` JWT, with
 * honest empty states when there is nothing to show yet. A 401 clears
 * the stored token and falls back to the sign-in form.
 */

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';

interface DashboardData {
  me: CurrentUser;
  tournaments: TournamentSummary[];
  entries: LeaderboardEntry[];
}

type DashboardResult =
  | { status: 'ok'; data: DashboardData }
  | { status: 'unauthorized' }
  | { status: 'error'; message: string };

async function fetchDashboard(token: string): Promise<DashboardResult> {
  const headers = { authorization: `Bearer ${token}` };
  let meRes: Response, tournamentsRes: Response, boardRes: Response;
  try {
    [meRes, tournamentsRes, boardRes] = await Promise.all([
      fetch(`${API_URL}/api/users/me`, { headers }),
      fetch(`${API_URL}/api/tournaments`, { headers }),
      fetch(`${API_URL}/api/leaderboard/global`, { headers }),
    ]);
  } catch {
    return { status: 'error', message: 'Could not reach the server. Please reload.' };
  }
  if (meRes.status === 401 || tournamentsRes.status === 401 || boardRes.status === 401) {
    return { status: 'unauthorized' };
  }
  if (!meRes.ok || !tournamentsRes.ok || !boardRes.ok) {
    return { status: 'error', message: 'Something went wrong loading the dashboard.' };
  }
  const me = (await meRes.json()) as CurrentUser;
  const tournamentsBody = (await tournamentsRes.json()) as { tournaments: TournamentSummary[] };
  const boardBody = (await boardRes.json()) as { entries: LeaderboardEntry[] };
  return {
    status: 'ok',
    data: { me, tournaments: tournamentsBody.tournaments, entries: boardBody.entries },
  };
}

type ViewState =
  | { phase: 'loading' }
  | { phase: 'signedOut' }
  | { phase: 'error'; message: string }
  | { phase: 'ready'; data: DashboardData };

function Card({
  title,
  children,
}: Readonly<{ title: string; children: React.ReactNode }>) {
  return (
    <section className="rounded-lg border border-border bg-surface p-5">
      <h2 className="mb-3 text-base font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Empty({ text }: Readonly<{ text: string }>) {
  return <p className="text-sm text-text-muted">{text}</p>;
}

export default function DashboardHome() {
  const [state, setState] = useState<ViewState>({ phase: 'loading' });

  useEffect(() => {
    const token = window.localStorage.getItem(TOKEN_KEY);
    if (token === null) {
      void Promise.resolve().then(() => setState({ phase: 'signedOut' }));
      return;
    }
    void fetchDashboard(token).then((result) => {
      if (result.status === 'unauthorized') {
        window.localStorage.removeItem(TOKEN_KEY);
        setState({ phase: 'signedOut' });
        return;
      }
      if (result.status === 'error') {
        setState({ phase: 'error', message: result.message });
        return;
      }
      setState({ phase: 'ready', data: result.data });
    });
  }, []);

  if (state.phase === 'loading') {
    return <p className="text-sm text-text-muted">Loading…</p>;
  }
  if (state.phase === 'signedOut') {
    return (
      <div className="mx-auto flex max-w-5xl flex-col gap-6">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Company Poker Club</h1>
          <p className="mt-1 text-sm text-text-muted">
            Your next tournament, stats and standings — all in one place.
          </p>
        </div>
        <SignIn />
      </div>
    );
  }
  if (state.phase === 'error') {
    return (
      <div className="mx-auto flex max-w-5xl flex-col gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">Company Poker Club</h1>
        <p role="alert" className="text-sm text-red-400">
          {state.message}
        </p>
      </div>
    );
  }

  const { me, tournaments, entries } = state.data;
  const next = nextTournament(tournaments);
  const recent = recentTournaments(tournaments, 5);
  const mine = myLeaderboardEntry(entries, me.id);
  const preview = entries.slice(0, 5);

  const signOut = () => {
    window.localStorage.removeItem(TOKEN_KEY);
    window.location.reload();
  };

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            Welcome back, {displayNameOf(me)}
          </h1>
          <p className="mt-1 text-sm text-text-muted">
            Your next tournament, stats and standings — all in one place.
          </p>
        </div>
        <button
          type="button"
          onClick={signOut}
          className="rounded-md border border-border bg-surface-raised px-3 py-1.5 text-sm font-medium transition-colors hover:bg-surface"
        >
          Sign out
        </button>
      </div>

      <div className="grid gap-6 md:grid-cols-2">
        <Card title="Next tournament">
          {next ? (
            <>
              <p className="text-sm font-medium">{next.name}</p>
              <p className="mt-1 text-sm text-text-muted">
                {tournamentStatusLabel(next.status)} · {next.startingChips.toLocaleString()}{' '}
                chips · blinds {next.smallBlind}/{next.bigBlind}
                {next.startsAt
                  ? ` · starts ${new Date(next.startsAt).toLocaleString()}`
                  : ' · start time to be announced'}
              </p>
              <Link
                href={`/tournaments/${next.id}`}
                className="mt-4 inline-block rounded-md bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover"
              >
                Open waiting room
              </Link>
            </>
          ) : (
            <>
              <Empty text="No tournament scheduled yet. When an admin creates one, it will show up here with registration." />
              <Link
                href="/tournaments"
                className="mt-4 inline-block rounded-md bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover"
              >
                View tournaments
              </Link>
            </>
          )}
        </Card>

        <Card title="My statistics">
          {mine ? (
            <dl className="grid grid-cols-3 gap-4 text-center">
              <div>
                <dt className="text-xs text-text-muted">Rank</dt>
                <dd className="tabular mt-1 text-xl font-semibold">{mine.rank}</dd>
              </div>
              <div>
                <dt className="text-xs text-text-muted">Points</dt>
                <dd className="tabular mt-1 text-xl font-semibold">{mine.totalPoints}</dd>
              </div>
              <div>
                <dt className="text-xs text-text-muted">Tournaments</dt>
                <dd className="tabular mt-1 text-xl font-semibold">{mine.tournaments}</dd>
              </div>
            </dl>
          ) : (
            <>
              <dl className="grid grid-cols-3 gap-4 text-center">
                <div>
                  <dt className="text-xs text-text-muted">Rank</dt>
                  <dd className="tabular mt-1 text-xl font-semibold">—</dd>
                </div>
                <div>
                  <dt className="text-xs text-text-muted">Points</dt>
                  <dd className="tabular mt-1 text-xl font-semibold">—</dd>
                </div>
                <div>
                  <dt className="text-xs text-text-muted">Tournaments</dt>
                  <dd className="tabular mt-1 text-xl font-semibold">—</dd>
                </div>
              </dl>
              <p className="mt-3 text-sm text-text-muted">
                Play your first tournament to see stats here.
              </p>
            </>
          )}
        </Card>
      </div>

      <div className="grid gap-6 md:grid-cols-2">
        <Card title="Recent tournaments">
          {recent.length > 0 ? (
            <ul className="flex flex-col gap-2">
              {recent.map((tournament) => (
                <li key={tournament.id} className="flex items-center justify-between gap-3">
                  <span className="text-sm">{tournament.name}</span>
                  <Link
                    href={`/tournaments/${tournament.id}`}
                    className="text-sm font-medium text-primary-hover hover:underline"
                  >
                    Results
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <Empty text="No finished tournaments yet." />
          )}
        </Card>

        <Card title="Global leaderboard">
          {preview.length > 0 ? (
            <ol className="flex flex-col gap-2">
              {preview.map((entry) => (
                <li key={entry.userId} className="flex items-center justify-between gap-3 text-sm">
                  <span>
                    <span className="tabular text-text-muted">{entry.rank}.</span>{' '}
                    {entry.displayName}
                    {entry.userId === me.id ? ' (You)' : ''}
                  </span>
                  <span className="tabular font-medium">{entry.totalPoints} pts</span>
                </li>
              ))}
            </ol>
          ) : (
            <Empty text="No points awarded yet. The leaderboard fills up once tournaments finish." />
          )}
          <Link
            href="/leaderboard"
            className="mt-4 inline-block text-sm font-medium text-primary-hover hover:underline"
          >
            View full leaderboard →
          </Link>
        </Card>
      </div>
    </div>
  );
}
