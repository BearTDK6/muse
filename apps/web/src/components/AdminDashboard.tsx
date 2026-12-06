'use client';

import { useEffect, useState } from 'react';
import {
  auditActionLabel,
  formatAdminName,
  tournamentStatusLabel,
  type AdminOverview,
  type AuditLogEntry,
  type TournamentHistory,
} from '../lib/admin';

/**
 * ADMIN-01 — admin dashboard (PRD §5.3, docs/api-contract.md §1.10).
 * Rendered by `app/admin/page.tsx` behind a `<Suspense>` boundary.
 *
 * Four sections, all from the admin endpoints: totals (employees,
 * online now, active/completed tournaments), the live tables of every
 * tournament in play (seats + a hand summary — the API never sends
 * hole cards), tournament history (open any finished tournament for
 * its final standings, tables and audit trail), and the game log
 * (audit rows, newest first, paginated).
 *
 * Auth is the JWT from AUTH-01, read from `localStorage` (`cpc_token`).
 * Sign-in lives on the dashboard (WEB-02); without a token the page
 * shows an honest "sign in" state; a signed-in player sees an
 * "admin only" state instead of fake data.
 */

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';
const TOKEN_KEY = 'cpc_token';
const LOG_PAGE_SIZE = 20;

async function fetchJson(token: string, path: string): Promise<unknown> {
  const res = await fetch(`${API_URL}${path}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (res.status === 401) throw Object.assign(new Error('unauthorized'), { status: 401 });
  if (res.status === 403) throw Object.assign(new Error('forbidden'), { status: 403 });
  if (!res.ok) throw new Error('Could not load the admin dashboard');
  return res.json();
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

function Stat({
  label,
  value,
  sub,
}: Readonly<{ label: string; value: string; sub?: string }>) {
  return (
    <div className="rounded-lg border border-border bg-surface p-4 text-center">
      <dt className="text-xs text-text-muted">{label}</dt>
      <dd className="tabular mt-1 text-2xl font-semibold">{value}</dd>
      {sub ? <dd className="mt-1 text-xs text-text-muted">{sub}</dd> : null}
    </div>
  );
}

function Section({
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

export default function AdminDashboard() {
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [logEntries, setLogEntries] = useState<AuditLogEntry[]>([]);
  const [logTotal, setLogTotal] = useState(0);
  const [logLoadingMore, setLogLoadingMore] = useState(false);
  const [history, setHistory] = useState<TournamentHistory | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  // `null` = not known yet (first render / loading); `false` = no usable token.
  const [hasToken, setHasToken] = useState<boolean | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // First load: overview + the first page of the game log. All state
  // updates happen inside the promise callbacks — never synchronously
  // in the effect body (react-hooks/set-state-in-effect).
  useEffect(() => {
    let cancelled = false;
    const token = window.localStorage.getItem(TOKEN_KEY);
    const pending: Promise<{ overview: AdminOverview; log: { entries: AuditLogEntry[]; total: number } } | null> =
      token === null
        ? Promise.resolve(null)
        : Promise.all([
            fetchJson(token, '/api/admin/overview') as Promise<AdminOverview>,
            fetchJson(token, `/api/admin/audit-log?limit=${LOG_PAGE_SIZE}`) as Promise<{
              entries: AuditLogEntry[];
              total: number;
            }>,
          ]).then(([overviewData, logData]) => ({ overview: overviewData, log: logData }));
    pending
      .then((result) => {
        if (cancelled) return;
        if (result === null) {
          setHasToken(false);
          return;
        }
        setHasToken(true);
        setOverview(result.overview);
        setLogEntries(result.log.entries);
        setLogTotal(result.log.total);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof Error && err.message === 'unauthorized') {
          setHasToken(false);
        } else if (err instanceof Error && err.message === 'forbidden') {
          setHasToken(true);
          setForbidden(true);
        } else {
          setError(err instanceof Error ? err.message : 'Could not load the admin dashboard');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // Runs once on mount.
  }, []);

  function loadMoreLog() {
    const token = window.localStorage.getItem(TOKEN_KEY);
    if (token === null || logLoadingMore) return;
    setLogLoadingMore(true);
    (fetchJson(token, `/api/admin/audit-log?limit=${LOG_PAGE_SIZE}&offset=${logEntries.length}`) as Promise<{
      entries: AuditLogEntry[];
      total: number;
    }>)
      .then((page) => {
        setLogEntries((prev) => [...prev, ...page.entries]);
        setLogTotal(page.total);
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : 'Could not load more of the game log');
      })
      .finally(() => setLogLoadingMore(false));
  }

  function openHistory(tournamentId: string) {
    const token = window.localStorage.getItem(TOKEN_KEY);
    if (token === null) return;
    setHistoryLoading(true);
    setError(null);
    (fetchJson(token, `/api/admin/tournaments/${tournamentId}/history`) as Promise<TournamentHistory>)
      .then((data) => setHistory(data))
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : 'Could not load the tournament history');
      })
      .finally(() => setHistoryLoading(false));
  }

  function retry() {
    window.location.reload();
  }

  if (loading) {
    return (
      <div className="mx-auto flex max-w-5xl flex-col gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">Admin dashboard</h1>
        <p className="text-sm text-text-muted">Loading the admin dashboard…</p>
      </div>
    );
  }

  if (hasToken === false) {
    return (
      <div className="mx-auto flex max-w-5xl flex-col gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">Admin dashboard</h1>
        <p className="text-sm text-text-muted">
          Sign in with an admin account to see the dashboard.{' '}
          <a href="/" className="font-medium text-primary-hover hover:underline">
            Sign in on the dashboard
          </a>
          , then come back here.
        </p>
      </div>
    );
  }

  if (forbidden) {
    return (
      <div className="mx-auto flex max-w-5xl flex-col gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">Admin dashboard</h1>
        <p className="text-sm text-text-muted">
          This page is for admins only. Your account does not have the admin role.
        </p>
      </div>
    );
  }

  if (error !== null && overview === null) {
    return (
      <div className="mx-auto flex max-w-5xl flex-col gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">Admin dashboard</h1>
        <p className="text-sm text-text-muted">{error}</p>
        <button
          type="button"
          onClick={retry}
          className="w-fit rounded-md bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover"
        >
          Retry
        </button>
      </div>
    );
  }

  if (overview === null) return null;
  const completedTournaments = overview.recentTournaments.filter((t) => t.status === 'COMPLETED');

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Admin dashboard</h1>
        <p className="mt-1 text-sm text-text-muted">
          Employees, live tables, tournament history and the game log.
        </p>
      </div>

      {error !== null ? <p className="text-sm text-red-600">{error}</p> : null}

      <dl className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <Stat
          label="Employees"
          value={String(overview.employees.total)}
          sub={`${overview.employees.active} active · ${overview.employees.disabled} disabled`}
        />
        <Stat
          label="Online now"
          value={String(overview.online.count)}
          sub={
            overview.online.users.length > 0
              ? overview.online.users
                  .map((u) => formatAdminName(u.fullName, u.nickname))
                  .join(', ')
              : 'Nobody online'
          }
        />
        <Stat label="Active tournaments" value={String(overview.tournaments.active)} />
        <Stat label="Completed tournaments" value={String(overview.tournaments.completed)} />
      </dl>

      <Section title="Live tables">
        {overview.liveTables.length === 0 ? (
          <p className="text-sm text-text-muted">No tables in play right now.</p>
        ) : (
          <ul className="flex flex-col gap-4">
            {overview.liveTables.map((live) => (
              <li key={live.table.id} className="rounded-md border border-border p-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="font-medium">
                    {live.tournament.name} — Table {live.table.tableNumber}
                  </p>
                  <p className="text-xs text-text-muted">
                    {tournamentStatusLabel(live.tournament.status)} ·{' '}
                    {live.hand === null
                      ? 'No hand in progress'
                      : `Hand ${live.hand.handNumber} · ${live.hand.phase} · pot ${live.hand.pot} · ${live.hand.boardCards} board card${live.hand.boardCards === 1 ? '' : 's'} · ${live.hand.playersActive} still in${live.hand.playersAllIn > 0 ? ` · ${live.hand.playersAllIn} all-in` : ''}`}
                  </p>
                </div>
                <ul className="mt-3 grid gap-2 sm:grid-cols-2">
                  {live.table.seats.map((seat) => (
                    <li
                      key={seat.id}
                      className={`flex items-center justify-between gap-2 text-sm ${seat.isActive ? '' : 'text-text-muted line-through'}`}
                    >
                      <span>
                        Seat {seat.seatNumber}:{' '}
                        {seat.user ? formatAdminName(seat.user.fullName, seat.user.nickname) : 'Unknown player'}
                        {seat.dealerButton ? ' (dealer)' : ''}
                        {live.hand?.toActPlayerId === seat.userId ? ' — to act' : ''}
                      </span>
                      <span className="tabular">{seat.chipBalance.toLocaleString()} chips</span>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Tournament history">
        {completedTournaments.length === 0 ? (
          <p className="text-sm text-text-muted">No finished tournaments yet.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {completedTournaments.map((tournament) => (
              <li key={tournament.id} className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm">
                  {tournament.name}{' '}
                  <span className="text-text-muted">· {formatTime(tournament.createdAt)}</span>
                </span>
                <button
                  type="button"
                  onClick={() =>
                    history?.tournament.id === tournament.id ? setHistory(null) : openHistory(tournament.id)
                  }
                  disabled={historyLoading && history?.tournament.id !== tournament.id}
                  className="rounded-md border border-border px-3 py-1 text-sm font-medium transition-colors hover:bg-surface-raised disabled:opacity-50"
                >
                  {history?.tournament.id === tournament.id ? 'Close history' : 'View history'}
                </button>
              </li>
            ))}
          </ul>
        )}
        {historyLoading ? <p className="mt-3 text-sm text-text-muted">Loading history…</p> : null}
        {history !== null ? (
          <div className="mt-4 rounded-md border border-border p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="font-medium">{history.tournament.name}</h3>
              <button
                type="button"
                onClick={() => setHistory(null)}
                className="rounded-md border border-border px-3 py-1 text-sm font-medium transition-colors hover:bg-surface-raised"
              >
                Close
              </button>
            </div>
            {history.completed ? (
              <table className="mt-3 w-full text-sm">
                <thead>
                  <tr className="text-left text-text-muted">
                    <th className="py-1 pr-2 font-medium">Rank</th>
                    <th className="py-1 pr-2 font-medium">Player</th>
                    <th className="py-1 pr-2 font-medium">Points</th>
                    <th className="py-1 font-medium">Department</th>
                  </tr>
                </thead>
                <tbody>
                  {history.entries.map((entry) => (
                    <tr key={entry.userId} className="border-t border-border">
                      <td className="tabular py-1 pr-2">{entry.rank}</td>
                      <td className="py-1 pr-2">{entry.displayName}</td>
                      <td className="tabular py-1 pr-2">{entry.totalPoints}</td>
                      <td className="py-1">{entry.department ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="mt-3 text-sm text-text-muted">
                This tournament has not finished yet, so there are no final standings.
              </p>
            )}
            <p className="mt-3 text-sm text-text-muted">
              {history.tables.length} table{history.tables.length === 1 ? '' : 's'} ·{' '}
              {history.audit.length} logged event{history.audit.length === 1 ? '' : 's'}
            </p>
            {history.audit.length > 0 ? (
              <ul className="mt-2 flex flex-col gap-1 text-sm">
                {history.audit.map((entry) => (
                  <li key={entry.id} className="text-text-muted">
                    {formatTime(entry.createdAt)} — {auditActionLabel(entry.action)}
                    {entry.actor ? ` by ${formatAdminName(entry.actor.fullName, entry.actor.nickname)}` : ''}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </Section>

      <Section title="Game log">
        {logEntries.length === 0 ? (
          <p className="text-sm text-text-muted">No game events logged yet.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {logEntries.map((entry) => (
              <li key={entry.id} className="text-sm">
                <span className="text-text-muted">{formatTime(entry.createdAt)} — </span>
                {auditActionLabel(entry.action)}
                {entry.actor ? (
                  <span>
                    {' '}
                    by {formatAdminName(entry.actor.fullName, entry.actor.nickname)}
                  </span>
                ) : (
                  ' by system'
                )}
                {entry.entityId ? <span className="text-text-muted"> · {entry.entity} {entry.entityId.slice(0, 8)}</span> : null}
              </li>
            ))}
          </ul>
        )}
        {logEntries.length < logTotal ? (
          <button
            type="button"
            onClick={loadMoreLog}
            disabled={logLoadingMore}
            className="mt-3 rounded-md border border-border px-3 py-1 text-sm font-medium transition-colors hover:bg-surface-raised disabled:opacity-50"
          >
            {logLoadingMore ? 'Loading…' : `Load more (${logTotal - logEntries.length} remaining)`}
          </button>
        ) : null}
      </Section>
    </div>
  );
}
