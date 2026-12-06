'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { tournamentStatusLabel } from '../lib/admin';
import {
  TOKEN_KEY,
  type CurrentUser,
  type TournamentSummary,
} from '../lib/session';

/**
 * WEB-02 — tournament list (PRD §5.3 Screen 2), wired to the real API.
 *
 * Lists every tournament from `GET /api/tournaments` with its status,
 * buy-in structure and a link into the waiting room (TRN-03), where
 * registration happens. Admins additionally get the create form
 * (TRN-01: name only, the rest takes the PRD defaults). Signed out, the
 * page points back to the dashboard sign-in instead of faking a list.
 */

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';

interface ListData {
  me: CurrentUser;
  tournaments: TournamentSummary[];
}

type ListResult =
  | { status: 'ok'; data: ListData }
  | { status: 'unauthorized' }
  | { status: 'error'; message: string };

async function fetchList(token: string): Promise<ListResult> {
  const headers = { authorization: `Bearer ${token}` };
  let meRes: Response, tournamentsRes: Response;
  try {
    [meRes, tournamentsRes] = await Promise.all([
      fetch(`${API_URL}/api/users/me`, { headers }),
      fetch(`${API_URL}/api/tournaments`, { headers }),
    ]);
  } catch {
    return { status: 'error', message: 'Could not reach the server. Please reload.' };
  }
  if (meRes.status === 401 || tournamentsRes.status === 401) {
    return { status: 'unauthorized' };
  }
  if (!meRes.ok || !tournamentsRes.ok) {
    return { status: 'error', message: 'Something went wrong loading the tournaments.' };
  }
  const me = (await meRes.json()) as CurrentUser;
  const body = (await tournamentsRes.json()) as { tournaments: TournamentSummary[] };
  return { status: 'ok', data: { me, tournaments: body.tournaments } };
}

type ViewState =
  | { phase: 'loading' }
  | { phase: 'signedOut' }
  | { phase: 'error'; message: string }
  | { phase: 'ready'; data: ListData };

export default function TournamentList() {
  const [state, setState] = useState<ViewState>({ phase: 'loading' });
  const [newName, setNewName] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const load = useCallback((token: string) => {
    void fetchList(token).then((result) => {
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

  useEffect(() => {
    const token = window.localStorage.getItem(TOKEN_KEY);
    if (token === null) {
      void Promise.resolve().then(() => setState({ phase: 'signedOut' }));
      return;
    }
    load(token);
  }, [load]);

  const createTournament = (event: React.FormEvent) => {
    event.preventDefault();
    const token = window.localStorage.getItem(TOKEN_KEY);
    if (token === null || creating || newName.trim() === '') return;
    setCreating(true);
    setCreateError(null);
    void (async () => {
      try {
        const res = await fetch(`${API_URL}/api/tournaments`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ name: newName.trim() }),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { error?: string } | null;
          setCreateError(
            body?.error === 'validation_error'
              ? 'Please enter a tournament name (max 100 characters).'
              : 'Could not create the tournament. Please try again.',
          );
          return;
        }
        setNewName('');
        load(token);
      } catch {
        setCreateError('Could not reach the server. Please try again.');
      } finally {
        setCreating(false);
      }
    })();
  };

  if (state.phase === 'loading') {
    return <p className="text-sm text-text-muted">Loading…</p>;
  }
  if (state.phase === 'signedOut') {
    return (
      <div className="mx-auto flex max-w-5xl flex-col gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">Tournaments</h1>
        <p className="text-sm text-text-muted">
          Sign in to see the tournament list and register.{' '}
          <Link href="/" className="font-medium text-primary-hover hover:underline">
            Go to sign-in →
          </Link>
        </p>
      </div>
    );
  }
  if (state.phase === 'error') {
    return (
      <div className="mx-auto flex max-w-5xl flex-col gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">Tournaments</h1>
        <p role="alert" className="text-sm text-red-400">
          {state.message}
        </p>
      </div>
    );
  }

  const { me, tournaments } = state.data;
  const ordered = [...tournaments].reverse();

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-6">
      <h1 className="text-2xl font-semibold tracking-tight">Tournaments</h1>

      {me.role === 'ADMIN' && (
        <section className="rounded-lg border border-border bg-surface p-5">
          <h2 className="mb-3 text-base font-semibold">Create a tournament</h2>
          <form onSubmit={createTournament} className="flex flex-wrap items-end gap-3">
            <label className="flex min-w-64 flex-1 flex-col gap-1 text-sm text-text-muted">
              Name
              <input
                type="text"
                value={newName}
                onChange={(event) => setNewName(event.target.value)}
                placeholder="Friday Night Poker"
                maxLength={100}
                className="rounded-md border border-border bg-surface-raised px-3 py-2 text-sm text-text"
              />
            </label>
            <button
              type="submit"
              disabled={creating || newName.trim() === ''}
              className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover disabled:opacity-60"
            >
              {creating ? 'Creating…' : 'Create'}
            </button>
          </form>
          <p className="mt-2 text-xs text-text-muted">
            New tournaments start as drafts with the standard structure: 20 seats,{' '}
            10,000 chips, blinds 50/100 every 10 minutes.
          </p>
          {createError && (
            <p role="alert" className="mt-2 text-sm text-red-400">
              {createError}
            </p>
          )}
        </section>
      )}

      {ordered.length === 0 ? (
        <p className="text-sm text-text-muted">
          No tournaments yet. When an admin creates one, it will appear here.
        </p>
      ) : (
        <ul className="flex flex-col gap-3">
          {ordered.map((tournament) => (
            <li
              key={tournament.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface p-4"
            >
              <div>
                <p className="text-sm font-medium">{tournament.name}</p>
                <p className="mt-0.5 text-sm text-text-muted">
                  {tournamentStatusLabel(tournament.status)} · up to {tournament.maxPlayers}{' '}
                  players · {tournament.startingChips.toLocaleString()} chips · blinds{' '}
                  {tournament.smallBlind}/{tournament.bigBlind}
                  {tournament.startsAt
                    ? ` · starts ${new Date(tournament.startsAt).toLocaleString()}`
                    : ''}
                </p>
              </div>
              <Link
                href={`/tournaments/${tournament.id}`}
                className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover"
              >
                {tournament.status === 'COMPLETED' ? 'View results' : 'Open waiting room'}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
