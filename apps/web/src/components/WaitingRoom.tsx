'use client';

import { useCallback, useEffect, useState } from 'react';

/**
 * TRN-03 — tournament waiting room (PRD §5.3 Screen 3, docs/api-contract.md §1.6).
 *
 * Shows the participant list with ready state (`REGISTERED` = not ready,
 * `CHECKED_IN` = ready), the tournament settings, and a countdown that
 * runs on **server time**: the API returns `serverTime` with every
 * response, the client derives its clock offset from it once per fetch,
 * and the ticking clock adds that offset to `Date.now()` — so a wrong
 * browser clock cannot shift the countdown.
 *
 * Auth is the JWT from AUTH-01, read from `localStorage` (`cpc_token`).
 * There is no login page yet, so without a token the room shows an
 * honest "sign in" state instead of fake data.
 */

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';
const TOKEN_KEY = 'cpc_token';

interface PublicProfile {
  id: string;
  fullName: string;
  nickname: string | null;
  avatarUrl: string | null;
  department: string | null;
  role: string;
  createdAt: string;
}

interface Tournament {
  id: string;
  name: string;
  description: string | null;
  status: string;
  maxPlayers: number;
  startingChips: number;
  smallBlind: number;
  bigBlind: number;
  blindInterval: number;
  startsAt: string | null;
  createdById: string;
  createdAt: string;
}

interface Participant {
  id: string;
  tournamentId: string;
  userId: string;
  status: 'REGISTERED' | 'CHECKED_IN';
  registeredAt: string;
  user: PublicProfile | null;
}

interface WaitingRoomData {
  tournament: Tournament;
  serverTime: string;
  startsAt: string | null;
  participants: Participant[];
  registeredCount: number;
  checkedInCount: number;
  total: number;
  seatsLeft: number;
}

function formatCountdown(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

function displayName(p: Participant): string {
  const user = p.user;
  if (!user) return 'Unknown player';
  return user.nickname ? `${user.fullName} (${user.nickname})` : user.fullName;
}

type FetchResult =
  | { status: 'ok'; room: WaitingRoomData; meId: string | null }
  | { status: 'unauthorized' };

/**
 * Pure fetch of the waiting room + the caller's identity: no state is
 * touched here, so the mounting effect may start it and update state
 * only inside the promise callbacks below (the React Compiler forbids
 * calling a setState-containing function synchronously from an effect).
 */
async function fetchWaitingRoom(token: string, tournamentId: string): Promise<FetchResult> {
  const [roomRes, meRes] = await Promise.all([
    fetch(`${API_URL}/api/tournaments/${tournamentId}/waiting-room`, {
      headers: { authorization: `Bearer ${token}` },
    }),
    fetch(`${API_URL}/api/users/me`, {
      headers: { authorization: `Bearer ${token}` },
    }),
  ]);
  if (roomRes.status === 401 || meRes.status === 401) {
    return { status: 'unauthorized' };
  }
  if (!roomRes.ok) {
    const body = (await roomRes.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error === 'not_found' ? 'Tournament not found' : 'Could not load the waiting room');
  }
  const room = (await roomRes.json()) as WaitingRoomData;
  const meId = meRes.ok ? ((await meRes.json()) as { id: string }).id : null;
  return { status: 'ok', room, meId };
}

export default function WaitingRoom({ tournamentId }: Readonly<{ tournamentId: string }>) {
  const [data, setData] = useState<WaitingRoomData | null>(null);
  const [myId, setMyId] = useState<string | null>(null);
  // `null` = not known yet (first render / loading); `false` = no usable token.
  const [hasToken, setHasToken] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [action, setAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  // Server clock minus local clock, measured at the last fetch. State,
  // not a ref: the countdown reads it during render.
  const [clockOffset, setClockOffset] = useState(0);

  /** Event-handler path (Refresh button, after check-in/register). */
  const load = useCallback(async () => {
    const token = window.localStorage.getItem(TOKEN_KEY);
    if (token === null) {
      setHasToken(false);
      setLoading(false);
      return;
    }
    try {
      const result = await fetchWaitingRoom(token, tournamentId);
      if (result.status === 'unauthorized') {
        setHasToken(false);
        setData(null);
        return;
      }
      setClockOffset(Date.parse(result.room.serverTime) - Date.now());
      setHasToken(true);
      setError(null);
      setData(result.room);
      if (result.meId !== null) setMyId(result.meId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the waiting room');
    } finally {
      setLoading(false);
    }
  }, [tournamentId]);

  // Initial load. All state updates happen inside the promise
  // callbacks — never synchronously in the effect body — and a missing
  // token resolves to `null` through the same chain, so there is no
  // synchronous setState here either (react-hooks/set-state-in-effect).
  useEffect(() => {
    let cancelled = false;
    const token = window.localStorage.getItem(TOKEN_KEY);
    const pending: Promise<FetchResult | null> =
      token === null ? Promise.resolve(null) : fetchWaitingRoom(token, tournamentId);
    pending
      .then((result) => {
        if (cancelled) return;
        if (result === null || result.status === 'unauthorized') {
          setHasToken(false);
          setData(null);
        } else {
          setClockOffset(Date.parse(result.room.serverTime) - Date.now());
          setHasToken(true);
          setError(null);
          setData(result.room);
          if (result.meId !== null) setMyId(result.meId);
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Could not load the waiting room');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [tournamentId]);

  // Tick the countdown once a second from the server-derived clock.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  function refresh() {
    setLoading(true);
    setError(null);
    void load();
  }

  async function act(path: string, label: string) {
    const token = window.localStorage.getItem(TOKEN_KEY);
    if (!token) return;
    setAction(label);
    setActionError(null);
    try {
      const res = await fetch(`${API_URL}/api/tournaments/${tournamentId}/${path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string; message?: string } | null;
        throw new Error(body?.message ?? body?.error ?? 'Request failed');
      }
      await load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Request failed');
    } finally {
      setAction(null);
    }
  }

  if (loading || hasToken === null) {
    return <p className="text-sm text-text-muted">Loading the waiting room…</p>;
  }

  if (!hasToken) {
    return (
      <div className="rounded-lg border border-border bg-surface p-5">
        <h2 className="mb-2 text-base font-semibold">Sign in to join the waiting room</h2>
        <p className="text-sm text-text-muted">
          This tournament&rsquo;s participants, ready state and countdown are
          shown once you sign in. The sign-in page arrives with a later task;
          until then, sign in through the API and save your token as{' '}
          <code className="text-text">{TOKEN_KEY}</code> in local storage.
        </p>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="rounded-lg border border-border bg-surface p-5">
        <p className="text-sm text-danger">{error ?? 'Could not load the waiting room'}</p>
        <button
          type="button"
          onClick={refresh}
          className="mt-4 rounded-md bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover"
        >
          Retry
        </button>
      </div>
    );
  }

  const { tournament } = data;
  const serverNow = now + clockOffset;
  const remaining = data.startsAt === null ? null : Date.parse(data.startsAt) - serverNow;
  const myEntry = myId === null ? undefined : data.participants.find((p) => p.userId === myId);
  const canCheckIn = myEntry?.status === 'REGISTERED';
  const canRegister = myEntry === undefined && data.seatsLeft > 0;
  const checkInOpen =
    tournament.status === 'DRAFT' || tournament.status === 'REGISTRATION' || tournament.status === 'CHECK_IN';

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{tournament.name}</h1>
        <p className="mt-1 text-sm text-text-muted">
          {tournament.description ?? 'Waiting room'} · {tournament.status} ·{' '}
          {data.total}/{tournament.maxPlayers} players · {data.checkedInCount} checked in
        </p>
      </div>

      <section className="rounded-lg border border-border bg-surface p-5">
        <h2 className="mb-3 text-base font-semibold">Countdown</h2>
        {remaining === null ? (
          <p className="text-sm text-text-muted">Start time not set yet — an admin will announce it.</p>
        ) : remaining <= 0 ? (
          <p className="text-sm">
            <span className="tabular text-xl font-semibold">00:00:00</span> — starting soon
          </p>
        ) : (
          <p className="text-sm text-text-muted">
            Starts in <span className="tabular text-xl font-semibold text-text">{formatCountdown(remaining)}</span>{' '}
            (server time)
          </p>
        )}
      </section>

      {(tournament.status === 'STARTING' || tournament.status === 'IN_PROGRESS') && (
        <section className="rounded-lg border border-primary/40 bg-primary/10 p-5">
          <h2 className="mb-1 text-base font-semibold">The tournament has started</h2>
          <p className="text-sm text-text-muted">Your table is ready — cards, pot and the action panel are in the game room.</p>
          <a
            href={`/game-room?tournamentId=${tournament.id}`}
            className="mt-3 inline-block rounded-md bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover"
          >
            Open my table
          </a>
        </section>
      )}

      <section className="rounded-lg border border-border bg-surface p-5">
        <h2 className="mb-3 text-base font-semibold">Participants</h2>
        {data.participants.length === 0 ? (
          <p className="text-sm text-text-muted">No one has registered yet.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-border">
            {data.participants.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-4 py-2">
                <span className="text-sm">{displayName(p)}</span>
                {p.status === 'CHECKED_IN' ? (
                  <span className="rounded-full bg-success/15 px-2 py-0.5 text-xs font-medium text-success">Ready</span>
                ) : (
                  <span className="rounded-full bg-warning/15 px-2 py-0.5 text-xs font-medium text-warning">
                    Not ready
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        <div className="mt-4 flex flex-wrap items-center gap-3">
          {myEntry?.status === 'CHECKED_IN' ? (
            <p className="text-sm font-medium text-success">You are checked in.</p>
          ) : canCheckIn ? (
            <button
              type="button"
              disabled={action !== null || !checkInOpen}
              onClick={() => void act('checkin', 'checkin')}
              className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover disabled:opacity-50"
            >
              {action === 'checkin' ? 'Checking in…' : 'Check in'}
            </button>
          ) : canRegister ? (
            <button
              type="button"
              disabled={action !== null}
              onClick={() => void act('register', 'register')}
              className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover disabled:opacity-50"
            >
              {action === 'register' ? 'Registering…' : 'Register'}
            </button>
          ) : myEntry === undefined && data.seatsLeft <= 0 ? (
            <p className="text-sm text-text-muted">This tournament is full.</p>
          ) : null}
          {!checkInOpen && myEntry?.status === 'REGISTERED' && (
            <p className="text-sm text-text-muted">Check-in is closed for this tournament.</p>
          )}
          <button
            type="button"
            onClick={refresh}
            className="rounded-md border border-border bg-surface-raised px-4 py-2 text-sm font-medium transition-colors hover:bg-surface"
          >
            Refresh
          </button>
          {actionError !== null && <p className="text-sm text-danger">{actionError}</p>}
        </div>
      </section>

      <section className="rounded-lg border border-border bg-surface p-5">
        <h2 className="mb-3 text-base font-semibold">Tournament settings</h2>
        <dl className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
          <div>
            <dt className="text-xs text-text-muted">Starting chips</dt>
            <dd className="tabular mt-1 font-semibold">{tournament.startingChips.toLocaleString()}</dd>
          </div>
          <div>
            <dt className="text-xs text-text-muted">Blinds</dt>
            <dd className="tabular mt-1 font-semibold">
              {tournament.smallBlind}/{tournament.bigBlind}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-text-muted">Blind interval</dt>
            <dd className="tabular mt-1 font-semibold">{tournament.blindInterval} min</dd>
          </div>
          <div>
            <dt className="text-xs text-text-muted">Seats left</dt>
            <dd className="tabular mt-1 font-semibold">{data.seatsLeft}</dd>
          </div>
        </dl>
      </section>
    </div>
  );
}
