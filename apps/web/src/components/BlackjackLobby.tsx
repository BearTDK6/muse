'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { blackjackSeatName, type BlackjackTableView } from '@/lib/blackjack-table';

/**
 * XB-05 — blackjack lobby (docs/api-contract.md §1.11).
 *
 * Lists the open + in-play tables (name, min/max bet, seats, who is
 * dealing) and creates a new table. Joining from here takes a buy-in
 * and lands on the table page; a table the viewer already sits at
 * links straight in. Auth is the JWT from AUTH-01, read from
 * `localStorage` (`cpc_token`), same as the waiting room.
 *
 * XB-08 — admins also get a Close button on every open table
 * (bets refunded, seats paid out, table CLOSED).
 */

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';
const TOKEN_KEY = 'cpc_token';

interface LobbyState {
  status: 'loading' | 'no-token' | 'ready' | 'error';
  tables: BlackjackTableView[];
  message: string | null;
  walletBalance: number | null;
  myTableIds: Set<string>;
  /** XB-08 — admins see a Close button on every open table. */
  isAdmin: boolean;
}

async function fetchJson<T>(token: string, path: string): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (res.status === 401) throw new Error('unauthorized');
  if (!res.ok) throw new Error('Could not load the blackjack lobby');
  return (await res.json()) as T;
}

export default function BlackjackLobby() {
  const router = useRouter();
  const [state, setState] = useState<LobbyState>({
    status: 'loading',
    tables: [],
    message: null,
    walletBalance: null,
    myTableIds: new Set(),
    isAdmin: false,
  });
  const [name, setName] = useState('');
  const [minBet, setMinBet] = useState('100');
  const [maxBet, setMaxBet] = useState('1000');
  const [maxPlayers, setMaxPlayers] = useState('6');
  const [buyIn, setBuyIn] = useState('5000');
  const [joiningId, setJoiningId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  async function load(token: string, silent = false) {
    if (!silent) {
      setRefreshing(true);
    }
    try {
      const [lobby, me] = await Promise.all([
        fetchJson<{ tables: BlackjackTableView[]; total: number }>(token, '/api/blackjack/tables'),
        fetchJson<{ id: string; chipBalance: number; role: string }>(token, '/api/users/me'),
      ]);
      setState({
        status: 'ready',
        tables: lobby.tables,
        message: null,
        walletBalance: me.chipBalance,
        myTableIds: new Set(
          lobby.tables.filter((t) => t.seats.some((s) => s.userId === me.id)).map((t) => t.id),
        ),
        isAdmin: me.role === 'ADMIN',
      });
    } catch (err: unknown) {
      setState((prev) => ({
        ...prev,
        status: 'error',
        message:
          err instanceof Error && err.message === 'unauthorized'
            ? 'Sign-in expired — sign in again and reload.'
            : 'Could not load the blackjack lobby',
      }));
    } finally {
      setRefreshing(false);
    }
  }

  useEffect(() => {
    const token = window.localStorage.getItem(TOKEN_KEY);
    if (token === null) {
      Promise.resolve().then(() =>
        setState({ status: 'no-token', tables: [], message: null, walletBalance: null, myTableIds: new Set(), isAdmin: false }),
      );
      return;
    }
    void load(token);
  }, []);

  // XB-08 — admin closes a table from the lobby: the open hand is
  // cancelled (bets refunded) and every seat is paid out; the table
  // drops off this list on the silent reload.
  const [closingId, setClosingId] = useState<string | null>(null);

  async function closeTable(tableId: string) {
    const token = window.localStorage.getItem(TOKEN_KEY);
    if (token === null || closingId !== null) return;
    setError(null);
    setClosingId(tableId);
    try {
      const res = await fetch(`${API_URL}/api/admin/blackjack/tables/${tableId}/close`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        setError(
          data?.error === 'table_closed'
            ? 'That table is already closed.'
            : 'Could not close the table — try again.',
        );
        return;
      }
      await load(token, true);
    } catch {
      setError('Could not reach the server — try again.');
    } finally {
      setClosingId(null);
    }
  }

  async function createTable() {
    const token = window.localStorage.getItem(TOKEN_KEY);
    if (token === null) return;
    const parsedMin = Number.parseInt(minBet, 10);
    const parsedMax = Number.parseInt(maxBet, 10);
    const parsedPlayers = Number.parseInt(maxPlayers, 10);
    if (name.trim().length === 0) {
      setError('Give the table a name first.');
      return;
    }
    if (!Number.isFinite(parsedMin) || !Number.isFinite(parsedMax) || parsedMin < 1 || parsedMax < parsedMin) {
      setError('Min bet must be at least 1 and no more than the max bet.');
      return;
    }
    if (!Number.isFinite(parsedPlayers) || parsedPlayers < 2 || parsedPlayers > 6) {
      setError('A table seats 2–6 players.');
      return;
    }
    setError(null);
    setCreating(true);
    try {
      const res = await fetch(`${API_URL}/api/blackjack/tables`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ name: name.trim(), minBet: parsedMin, maxBet: parsedMax, maxPlayers: parsedPlayers }),
      });
      if (!res.ok) {
        setError('Could not create the table — check the amounts and try again.');
        return;
      }
      const created = (await res.json()) as BlackjackTableView;
      router.push(`/blackjack/${created.id}`);
    } catch {
      setError('Could not reach the server — try again.');
    } finally {
      setCreating(false);
    }
  }

  async function joinTable(table: BlackjackTableView) {
    const token = window.localStorage.getItem(TOKEN_KEY);
    if (token === null) return;
    const amount = Number.parseInt(buyIn, 10);
    if (!Number.isFinite(amount) || amount < table.minBet) {
      setError(`Buy-in must be at least ${table.minBet.toLocaleString()} chips.`);
      return;
    }
    setError(null);
    setJoiningId(table.id);
    try {
      const res = await fetch(`${API_URL}/api/blackjack/tables/${table.id}/join`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ buyIn: amount }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        setError(
          data?.error === 'insufficient_wallet'
            ? 'Not enough chips in your wallet.'
            : data?.error === 'table_full'
              ? 'This table is full.'
              : 'Could not join the table — try again.',
        );
        return;
      }
      router.push(`/blackjack/${table.id}`);
    } catch {
      setError('Could not reach the server — try again.');
    } finally {
      setJoiningId(null);
    }
  }

  function refresh() {
    const token = window.localStorage.getItem(TOKEN_KEY);
    if (token === null) return;
    void load(token, true);
  }

  if (state.status === 'loading') {
    return <p className="text-sm text-text-muted">Loading the blackjack tables…</p>;
  }

  if (state.status === 'no-token') {
    return (
      <div className="rounded-lg border border-border bg-surface p-5">
        <h2 className="mb-2 text-base font-semibold">Sign in to play</h2>
        <p className="text-sm text-text-muted">
          Blackjack needs you to be signed in.{' '}
          <a href="/" className="font-medium text-primary-hover hover:underline">
            Sign in on the dashboard
          </a>
          , then come back here.
        </p>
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
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Blackjack</h1>
          <p className="mt-1 text-sm text-text-muted">
            Free-play xì rách — open tables, rotating dealer, no bot. The
            dealer draws below 16 and stands on 16+; blackjack, xì bàn and
            ngũ linh pay 3×.
            {state.walletBalance !== null ? ` Your wallet holds ${state.walletBalance.toLocaleString()} chips.` : ''}
          </p>
        </div>
        <button
          type="button"
          disabled={refreshing}
          onClick={refresh}
          className="rounded-md border border-border bg-surface-raised px-3 py-1.5 text-xs font-medium transition-colors hover:bg-surface disabled:opacity-50"
        >
          {refreshing ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      <section className="rounded-lg border border-border bg-surface p-4" aria-label="Create a table">
        <h2 className="mb-3 text-base font-semibold">Open a new table</h2>
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
            Table name
            <input
              type="text"
              value={name}
              maxLength={100}
              onChange={(e) => setName(e.target.value)}
              placeholder="Friday Table"
              className="w-48 rounded-md border border-border bg-surface-raised px-3 py-2 text-sm text-text"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
            Min bet
            <input
              type="number"
              inputMode="numeric"
              min={1}
              value={minBet}
              onChange={(e) => setMinBet(e.target.value)}
              className="tabular w-24 rounded-md border border-border bg-surface-raised px-3 py-2 text-sm text-text"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
            Max bet
            <input
              type="number"
              inputMode="numeric"
              min={1}
              value={maxBet}
              onChange={(e) => setMaxBet(e.target.value)}
              className="tabular w-24 rounded-md border border-border bg-surface-raised px-3 py-2 text-sm text-text"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
            Max players
            <input
              type="number"
              inputMode="numeric"
              min={2}
              max={6}
              value={maxPlayers}
              onChange={(e) => setMaxPlayers(e.target.value)}
              className="tabular w-20 rounded-md border border-border bg-surface-raised px-3 py-2 text-sm text-text"
            />
          </label>
          <button
            type="button"
            disabled={creating}
            onClick={createTable}
            className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover disabled:opacity-50"
          >
            {creating ? 'Creating…' : 'Create table'}
          </button>
        </div>
        <p className="mt-2 text-xs text-text-muted">
          The dealer seat rotates clockwise each hand and needs at least 5× the max bet in chips.
        </p>
      </section>

      {error !== null && <p className="text-sm text-danger" role="alert">{error}</p>}

      <section aria-label="Open tables">
        <h2 className="mb-2 text-base font-semibold">Open tables</h2>
        {state.tables.length === 0 ? (
          <p className="text-sm text-text-muted">
            No blackjack tables yet — open the first one above.
          </p>
        ) : (
          <ul className="flex flex-col gap-3">
            {state.tables.map((table) => {
              const dealer = table.seats.find((s) => s.dealer) ?? null;
              const seated = state.myTableIds.has(table.id);
              return (
                <li key={table.id} className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-border bg-surface p-4">
                  <div>
                    <p className="text-sm font-semibold">{table.name}</p>
                    <p className="text-xs text-text-muted">
                      {table.status} · Bets {table.minBet.toLocaleString()}–{table.maxBet.toLocaleString()} ·{' '}
                      {table.seats.length}/{table.maxPlayers} seated
                      {dealer ? ` · Dealer: ${blackjackSeatName(dealer)}` : ' · No dealer yet'}
                    </p>
                    <p className="text-xs text-text-muted">
                      {table.seats.length > 0
                        ? table.seats.map((s) => blackjackSeatName(s)).join(', ')
                        : 'Empty table'}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {seated ? (
                      <Link
                        href={`/blackjack/${table.id}`}
                        className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover"
                      >
                        Open my table
                      </Link>
                    ) : (
                      <>
                        <label className="sr-only" htmlFor={`buy-in-${table.id}`}>
                          Buy-in for {table.name}
                        </label>
                        <input
                          id={`buy-in-${table.id}`}
                          type="number"
                          inputMode="numeric"
                          min={table.minBet}
                          value={buyIn}
                          onChange={(e) => setBuyIn(e.target.value)}
                          aria-label={`Buy-in for ${table.name}`}
                          className="tabular w-24 rounded-md border border-border bg-surface-raised px-3 py-2 text-sm"
                        />
                        <button
                          type="button"
                          disabled={joiningId !== null}
                          onClick={() => void joinTable(table)}
                          className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover disabled:opacity-50"
                        >
                          {joiningId === table.id ? 'Joining…' : 'Take a seat'}
                        </button>
                      </>
                    )}
                    {state.isAdmin && (
                      <button
                        type="button"
                        disabled={closingId !== null}
                        onClick={() => void closeTable(table.id)}
                        className="rounded-md border border-danger bg-danger/10 px-3 py-2 text-sm font-medium text-danger transition-colors hover:bg-danger/20 disabled:opacity-50"
                      >
                        {closingId === table.id ? 'Closing…' : 'Close table'}
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
