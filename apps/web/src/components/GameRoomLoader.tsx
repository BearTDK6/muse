'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import PokerTable from '@/components/PokerTable';

/**
 * WS-04 — game-room entry (PRD §5.3 Screen 4).
 *
 * Resolves which table the viewer sits at:
 * - `?tableId=<id>` opens that table directly,
 * - `?tournamentId=<id>` finds the viewer's seat in that tournament's
 *   tables (via `GET /api/tournaments/:id/tables` + `GET /api/users/me`),
 * - no parameter lists the live tournaments (STARTING / IN_PROGRESS)
 *   with a link into each.
 *
 * Auth is the JWT from AUTH-01, read from `localStorage` (`cpc_token`),
 * same as the waiting room. No token → an honest sign-in state.
 */

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';
const TOKEN_KEY = 'cpc_token';

interface TournamentSummary {
  id: string;
  name: string;
  status: string;
  maxPlayers: number;
}

interface TableSeatSummary {
  userId: string;
}

interface TableSummary {
  id: string;
  tableNumber: number;
  seats: TableSeatSummary[];
}

type ResolveState =
  | { status: 'loading' }
  | { status: 'no-token' }
  | { status: 'table'; tableId: string }
  | { status: 'not-seated'; tournamentId: string }
  | { status: 'not-started'; tournamentId: string }
  | { status: 'error'; message: string }
  | { status: 'pick'; tournaments: TournamentSummary[] };

async function fetchJson<T>(token: string, path: string): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (res.status === 401) throw new Error('unauthorized');
  if (!res.ok) throw new Error('Could not load the game room');
  return (await res.json()) as T;
}

export default function GameRoomLoader() {
  const searchParams = useSearchParams();
  const tableId = searchParams.get('tableId');
  const tournamentId = searchParams.get('tournamentId');
  const [state, setState] = useState<ResolveState>({ status: 'loading' });

  // All state updates happen inside promise callbacks, never
  // synchronously in the effect body (react-hooks/set-state-in-effect).
  useEffect(() => {
    const token = window.localStorage.getItem(TOKEN_KEY);
    if (token === null) {
      Promise.resolve().then(() => setState({ status: 'no-token' }));
      return;
    }
    if (tableId !== null) {
      Promise.resolve().then(() => setState({ status: 'table', tableId }));
      return;
    }
    if (tournamentId !== null) {
      Promise.all([
        fetchJson<{ id: string }>(token, '/api/users/me'),
        fetchJson<{ tables: TableSummary[] }>(token, `/api/tournaments/${tournamentId}/tables`),
      ])
        .then(([me, body]) => {
          if (body.tables.length === 0) {
            setState({ status: 'not-started', tournamentId });
            return;
          }
          const mine = body.tables.find((t) => t.seats.some((s) => s.userId === me.id));
          if (!mine) {
            setState({ status: 'not-seated', tournamentId });
            return;
          }
          setState({ status: 'table', tableId: mine.id });
        })
        .catch((err: unknown) => {
          setState({
            status: 'error',
            message:
              err instanceof Error && err.message === 'unauthorized'
                ? 'Sign-in expired — sign in again and reload.'
                : 'Could not load the game room',
          });
        });
      return;
    }
    fetchJson<{ tournaments: TournamentSummary[] }>(token, '/api/tournaments?limit=100')
      .then((body) => {
        const live = body.tournaments.filter((t) => t.status === 'STARTING' || t.status === 'IN_PROGRESS');
        setState({ status: 'pick', tournaments: live });
      })
      .catch((err: unknown) => {
        setState({
          status: 'error',
          message:
            err instanceof Error && err.message === 'unauthorized'
              ? 'Sign-in expired — sign in again and reload.'
              : 'Could not load the game room',
        });
      });
  }, [tableId, tournamentId]);

  if (state.status === 'loading') {
    return <p className="text-sm text-text-muted">Finding your table…</p>;
  }

  if (state.status === 'no-token') {
    return (
      <div className="rounded-lg border border-border bg-surface p-5">
        <h2 className="mb-2 text-base font-semibold">Sign in to play</h2>
        <p className="text-sm text-text-muted">
          The game room needs you to be signed in.{' '}
          <a href="/" className="font-medium text-primary-hover hover:underline">
            Sign in on the dashboard
          </a>
          , then come back here.
        </p>
      </div>
    );
  }

  if (state.status === 'table') {
    return <PokerTable tableId={state.tableId} />;
  }

  if (state.status === 'not-started') {
    return (
      <div className="rounded-lg border border-border bg-surface p-5">
        <h2 className="mb-2 text-base font-semibold">This tournament hasn&rsquo;t started yet</h2>
        <p className="text-sm text-text-muted">
          Tables are assigned when an admin starts the tournament. Check the
          waiting room until then.
        </p>
        <Link
          href={`/tournaments/${state.tournamentId}`}
          className="mt-4 inline-block rounded-md bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover"
        >
          Open waiting room
        </Link>
      </div>
    );
  }

  if (state.status === 'not-seated') {
    return (
      <div className="rounded-lg border border-border bg-surface p-5">
        <h2 className="mb-2 text-base font-semibold">You don&rsquo;t have a seat in this tournament</h2>
        <p className="text-sm text-text-muted">
          Only seated players can open a table. If you registered, check
          the waiting room — tables are assigned at tournament start.
        </p>
        <Link
          href={`/tournaments/${state.tournamentId}`}
          className="mt-4 inline-block rounded-md bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover"
        >
          Open waiting room
        </Link>
      </div>
    );
  }

  if (state.status === 'error') {
    return (
      <div className="rounded-lg border border-border bg-surface p-5">
        <p className="text-sm text-danger">{state.message}</p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="mt-4 rounded-md bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover"
        >
          Retry
        </button>
      </div>
    );
  }

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-4">
      <h1 className="text-2xl font-semibold tracking-tight">Game Room</h1>
      {state.tournaments.length === 0 ? (
        <p className="text-sm text-text-muted">
          No tournament is live right now. Once a tournament starts, your
          table, cards, pot and action panel will live here.
        </p>
      ) : (
        <ul className="flex flex-col gap-3">
          {state.tournaments.map((t) => (
            <li key={t.id} className="flex items-center justify-between gap-4 rounded-lg border border-border bg-surface p-4">
              <div>
                <p className="text-sm font-semibold">{t.name}</p>
                <p className="text-xs text-text-muted">
                  {t.status} · up to {t.maxPlayers} players
                </p>
              </div>
              <Link
                href={`/game-room?tournamentId=${t.id}`}
                className="shrink-0 rounded-md bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover"
              >
                Open my table
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
