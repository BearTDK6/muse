import assert from 'node:assert/strict';
import test from 'node:test';
import { InMemoryAuditLogStore } from '../src/audit.ts';
import { parseAllowedEmails } from '../src/auth.ts';
import { computeBlindClock } from '../src/blind-clock.ts';
import { InMemoryRegistrationStore } from '../src/registrations.ts';
import { createAppServer } from '../src/server.ts';
import { InMemoryTableStore } from '../src/tables.ts';
import { InMemoryTournamentStore } from '../src/tournaments.ts';
import { InMemoryUserStore } from '../src/users.ts';

// TRN-05 acceptance (HTTP half — the live half runs against a real
// Postgres + the real server; see docs/task-breakdown.md TRN-05):
// the blind level advances on server time while paused it does not;
// cancel is only possible before/in progress with an audit record.

const SECRET = 'trn-05-test-secret';
const PLAYER_EMAILS = ['user1@company.com', 'user2@company.com'];

async function startTestServer() {
  const users = new InMemoryUserStore();
  const audit = new InMemoryAuditLogStore();
  const tournaments = new InMemoryTournamentStore();
  const registrations = new InMemoryRegistrationStore();
  const tables = new InMemoryTableStore();
  const server = createAppServer({
    auth: {
      jwtSecret: SECRET,
      jwtExpiresInSeconds: 3600,
      allowedEmails: parseAllowedEmails(
        ['admin@company.com', ...PLAYER_EMAILS].join(','),
      ),
    },
    users,
    audit,
    tournaments,
    registrations,
    tables,
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address();
  if (typeof address !== 'object' || !address) throw new Error('server did not bind');
  const base = `http://127.0.0.1:${address.port}`;
  // Seed the admin directly in the store: first login always creates a
  // PLAYER, and there is no bootstrap-admin endpoint yet.
  await users.create({ email: 'admin@company.com', fullName: 'Admin', role: 'ADMIN' });
  return { server, users, audit, tournaments, registrations, tables, base };
}

async function loginOk(base: string, email: string) {
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200, email);
  const body = (await res.json()) as { token: string; user: Record<string, unknown> };
  return body;
}

type TournamentBody = Record<string, unknown> & {
  id: string;
  status: string;
  blindClockStartedAt: string | null;
  pausedAt: string | null;
  pausedDurationMs: number;
  blindInterval: number;
};

type ClockBody = Record<string, unknown> & {
  tournament: TournamentBody;
  clock: {
    started: boolean;
    paused: boolean;
    elapsedMs: number;
    level: number;
    smallBlind: number;
    bigBlind: number;
    levelEndsAt: string | null;
    levelRemainingMs: number | null;
    serverTime: string;
  };
};

async function createOk(base: string, token: string, body: Record<string, unknown>) {
  const res = await fetch(`${base}/api/tournaments`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.equal(res.status, 201, JSON.stringify(body));
  return (await res.json()) as TournamentBody;
}

async function registerOk(base: string, token: string, tournamentId: string) {
  const res = await fetch(`${base}/api/tournaments/${tournamentId}/register`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(res.status, 201);
}

async function adminAction(base: string, token: string, tournamentId: string, action: string) {
  return fetch(`${base}/api/admin/tournaments/${tournamentId}/${action}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
  });
}

/** A tournament with 2 registered players, started (TRN-04) → STARTING. */
async function startedTournament(base: string, adminToken: string, name = 'Weekly') {
  const tournament = await createOk(base, adminToken, { name });
  for (const email of PLAYER_EMAILS) {
    const player = await loginOk(base, email);
    await registerOk(base, player.token, tournament.id);
  }
  const res = await adminAction(base, adminToken, tournament.id, 'start');
  assert.equal(res.status, 200);
  return (await res.json()) as { tournament: TournamentBody };
}

async function clockOk(base: string, token: string, tournamentId: string) {
  const res = await fetch(`${base}/api/tournaments/${tournamentId}/clock`, {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(res.status, 200);
  return (await res.json()) as ClockBody;
}

// --- Pure clock computation (no HTTP) ---------------------------------------

test('TRN-05: computeBlindClock is not started before begin', () => {
  const state = computeBlindClock(
    { blindClockStartedAt: null, pausedAt: null, pausedDurationMs: 0, blindInterval: 10 },
    new Date('2026-12-05T12:00:00Z'),
  );
  assert.equal(state.started, false);
  assert.equal(state.paused, false);
  assert.equal(state.elapsedMs, 0);
  assert.equal(state.level, 1);
  assert.equal(state.smallBlind, 50);
  assert.equal(state.bigBlind, 100);
  assert.equal(state.levelEndsAt, null);
  assert.equal(state.levelRemainingMs, null);
});

test('TRN-05: computeBlindClock advances levels on server time', () => {
  const startedAt = new Date('2026-12-05T12:00:00Z');
  const input = { blindClockStartedAt: startedAt, pausedAt: null, pausedDurationMs: 0, blindInterval: 10 };
  const at11 = computeBlindClock(input, new Date('2026-12-05T12:11:00Z'));
  assert.equal(at11.started, true);
  assert.equal(at11.paused, false);
  assert.equal(at11.elapsedMs, 11 * 60_000);
  assert.equal(at11.level, 2);
  assert.equal(at11.smallBlind, 100);
  assert.equal(at11.bigBlind, 200);
  assert.equal(at11.levelEndsAt?.toISOString(), '2026-12-05T12:20:00.000Z');
  assert.equal(at11.levelRemainingMs, 9 * 60_000);

  const at80 = computeBlindClock(input, new Date('2026-12-05T13:20:00Z'));
  assert.equal(at80.level, 8, 'caps at the last level');
  assert.equal(at80.smallBlind, 1000);
  assert.equal(at80.bigBlind, 2000);
  assert.equal(at80.levelEndsAt, null);
  assert.equal(at80.levelRemainingMs, null);
});

test('TRN-05: computeBlindClock freezes while paused and honours blindInterval', () => {
  const startedAt = new Date('2026-12-05T12:00:00Z');
  const pausedAt = new Date('2026-12-05T12:06:00Z');
  const input = {
    blindClockStartedAt: startedAt,
    pausedAt,
    pausedDurationMs: 0,
    blindInterval: 10,
  };
  // 10 minutes later in wall time, the clock has not moved.
  const frozen = computeBlindClock(input, new Date('2026-12-05T12:16:00Z'));
  assert.equal(frozen.paused, true);
  assert.equal(frozen.elapsedMs, 6 * 60_000);
  assert.equal(frozen.level, 1);
  assert.equal(frozen.levelRemainingMs, 4 * 60_000);
  assert.equal(frozen.levelEndsAt, null, 'no wall-clock end while paused');

  // A finished pause is excluded from elapsed time.
  const resumed = computeBlindClock(
    { blindClockStartedAt: startedAt, pausedAt: null, pausedDurationMs: 5 * 60_000, blindInterval: 10 },
    new Date('2026-12-05T12:16:00Z'),
  );
  assert.equal(resumed.elapsedMs, 11 * 60_000);
  assert.equal(resumed.level, 2);

  // A 5-minute blindInterval advances twice as fast.
  const fast = computeBlindClock(
    { blindClockStartedAt: startedAt, pausedAt: null, pausedDurationMs: 0, blindInterval: 5 },
    new Date('2026-12-05T12:06:00Z'),
  );
  assert.equal(fast.level, 2);
  assert.equal(fast.levelEndsAt?.toISOString(), '2026-12-05T12:10:00.000Z');
});

// --- HTTP: begin / pause / resume -------------------------------------------

test('TRN-05: begin anchors the clock and the clock endpoint reports level 1', async () => {
  const { server, base, audit } = await startTestServer();
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const { tournament } = await startedTournament(base, admin.token);

    // Before begin the clock is not started.
    const before = await clockOk(base, admin.token, tournament.id);
    assert.equal(before.clock.started, false);
    assert.equal(before.clock.level, 1);
    assert.equal(before.clock.elapsedMs, 0);
    assert.equal(before.tournament.status, 'STARTING');

    const res = await adminAction(base, admin.token, tournament.id, 'begin');
    assert.equal(res.status, 200);
    const begun = (await res.json()) as TournamentBody;
    assert.equal(begun.status, 'IN_PROGRESS');
    assert.ok(begun.blindClockStartedAt, 'begin anchors the clock');
    assert.equal(begun.pausedAt, null);
    assert.equal(begun.pausedDurationMs, 0);

    const after = await clockOk(base, admin.token, tournament.id);
    assert.equal(after.clock.started, true);
    assert.equal(after.clock.paused, false);
    assert.equal(after.clock.level, 1);
    assert.equal(after.clock.smallBlind, 50);
    assert.equal(after.clock.bigBlind, 100);
    assert.ok(after.clock.elapsedMs >= 0 && after.clock.elapsedMs < 5000, 'just begun');
    assert.ok(after.clock.levelEndsAt, 'running level has a wall-clock end');
    assert.ok(after.clock.levelRemainingMs !== null && after.clock.levelRemainingMs > 0);
    assert.ok(Date.parse(after.clock.serverTime) >= Date.parse(begun.blindClockStartedAt!));

    // A second begin is rejected.
    const again = await adminAction(base, admin.token, tournament.id, 'begin');
    assert.equal(again.status, 409);
    assert.equal(((await again.json()) as { error: string }).error, 'tournament_not_beginable');

    const entries = await audit.list(10);
    const beginEntry = entries.find((e) => e.action === 'tournament.begin');
    assert.ok(beginEntry, 'tournament.begin audit row exists');
    assert.equal(beginEntry.detail?.['previousStatus'], 'STARTING');
    assert.equal(beginEntry.detail?.['newStatus'], 'IN_PROGRESS');
  } finally {
    server.close();
  }
});

test('TRN-05: pause freezes the clock and resume continues it', async () => {
  const { server, base, audit } = await startTestServer();
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const { tournament } = await startedTournament(base, admin.token);
    await adminAction(base, admin.token, tournament.id, 'begin');

    const pausedRes = await adminAction(base, admin.token, tournament.id, 'pause');
    assert.equal(pausedRes.status, 200);
    const paused = (await pausedRes.json()) as TournamentBody;
    assert.equal(paused.status, 'PAUSED');
    assert.ok(paused.pausedAt, 'pause stores the pause instant');

    // While paused the clock does not move: two reads agree exactly.
    const first = await clockOk(base, admin.token, tournament.id);
    const second = await clockOk(base, admin.token, tournament.id);
    assert.equal(first.clock.paused, true);
    assert.equal(first.clock.elapsedMs, second.clock.elapsedMs, 'elapsed is frozen while paused');
    assert.equal(
      first.clock.levelRemainingMs,
      second.clock.levelRemainingMs,
      'remaining time is frozen while paused',
    );
    assert.equal(first.clock.levelEndsAt, null);

    // Pausing again is rejected; a player cannot resume.
    const pauseAgain = await adminAction(base, admin.token, tournament.id, 'pause');
    assert.equal(pauseAgain.status, 409);
    assert.equal(((await pauseAgain.json()) as { error: string }).error, 'tournament_not_pausable');
    const player = await loginOk(base, PLAYER_EMAILS[0]!);
    const playerResume = await adminAction(base, player.token, tournament.id, 'resume');
    assert.equal(playerResume.status, 403);

    await new Promise((resolve) => setTimeout(resolve, 20));
    const resumedRes = await adminAction(base, admin.token, tournament.id, 'resume');
    assert.equal(resumedRes.status, 200);
    const resumed = (await resumedRes.json()) as TournamentBody;
    assert.equal(resumed.status, 'IN_PROGRESS');
    assert.equal(resumed.pausedAt, null);
    assert.ok(resumed.pausedDurationMs >= 10, 'the finished pause is accumulated');

    const after = await clockOk(base, admin.token, tournament.id);
    assert.equal(after.clock.paused, false);
    assert.ok(after.clock.levelEndsAt, 'running again after resume');

    const entries = await audit.list(10);
    assert.ok(entries.some((e) => e.action === 'tournament.pause'), 'tournament.pause audit row');
    const resumeEntry = entries.find((e) => e.action === 'tournament.resume');
    assert.ok(resumeEntry, 'tournament.resume audit row exists');
    assert.equal(resumeEntry.detail?.['previousStatus'], 'PAUSED');
    assert.equal(resumeEntry.detail?.['newStatus'], 'IN_PROGRESS');
    assert.ok(typeof resumeEntry.detail?.['pausedMs'] === 'number');
  } finally {
    server.close();
  }
});

test('TRN-05: begin/pause/resume reject wrong statuses', async () => {
  const { server, base } = await startTestServer();
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const draft = await createOk(base, admin.token, { name: 'Draft' });
    for (const [action, error] of [
      ['begin', 'tournament_not_beginable'],
      ['pause', 'tournament_not_pausable'],
      ['resume', 'tournament_not_resumable'],
    ] as const) {
      const res = await adminAction(base, admin.token, draft.id, action);
      assert.equal(res.status, 409, action);
      assert.equal(((await res.json()) as { error: string }).error, error);
    }
    // Resume from IN_PROGRESS (not PAUSED) is also rejected.
    const { tournament } = await startedTournament(base, admin.token, 'Second');
    await adminAction(base, admin.token, tournament.id, 'begin');
    const resume = await adminAction(base, admin.token, tournament.id, 'resume');
    assert.equal(resume.status, 409);
    assert.equal(((await resume.json()) as { error: string }).error, 'tournament_not_resumable');
  } finally {
    server.close();
  }
});

// --- HTTP: cancel ------------------------------------------------------------

test('TRN-05: cancel works before/in progress with an audit record, then locks', async () => {
  const { server, base, audit } = await startTestServer();
  try {
    const admin = await loginOk(base, 'admin@company.com');

    const draft = await createOk(base, admin.token, { name: 'ToCancel' });
    const res = await adminAction(base, admin.token, draft.id, 'cancel');
    assert.equal(res.status, 200);
    const cancelled = (await res.json()) as TournamentBody;
    assert.equal(cancelled.status, 'CANCELLED');

    const again = await adminAction(base, admin.token, draft.id, 'cancel');
    assert.equal(again.status, 409);
    assert.equal(((await again.json()) as { error: string }).error, 'tournament_not_cancellable');

    // Cancel in progress is allowed too.
    const { tournament } = await startedTournament(base, admin.token, 'Live');
    await adminAction(base, admin.token, tournament.id, 'begin');
    const liveCancel = await adminAction(base, admin.token, tournament.id, 'cancel');
    assert.equal(liveCancel.status, 200);
    assert.equal(((await liveCancel.json()) as TournamentBody).status, 'CANCELLED');

    const entries = await audit.list(10);
    const cancels = entries.filter((e) => e.action === 'tournament.cancel');
    assert.equal(cancels.length, 2, 'one audit row per cancel');
    assert.deepEqual(
      cancels.map((e) => e.detail?.['previousStatus']).sort(),
      ['DRAFT', 'IN_PROGRESS'],
    );
    assert.ok(cancels.every((e) => e.detail?.['newStatus'] === 'CANCELLED'));
  } finally {
    server.close();
  }
});

// --- HTTP: auth / 404 ---------------------------------------------------------

test('TRN-05: lifecycle endpoints require admin, clock requires login', async () => {
  const { server, base } = await startTestServer();
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const player = await loginOk(base, PLAYER_EMAILS[0]!);
    const { tournament } = await startedTournament(base, admin.token);

    for (const action of ['begin', 'pause', 'resume', 'cancel'] as const) {
      const playerRes = await adminAction(base, player.token, tournament.id, action);
      assert.equal(playerRes.status, 403, `${action} as player`);
      const anonRes = await fetch(`${base}/api/admin/tournaments/${tournament.id}/${action}`, {
        method: 'POST',
      });
      assert.equal(anonRes.status, 401, `${action} anonymous`);
      const unknownRes = await adminAction(base, admin.token, 'no-such-id', action);
      assert.equal(unknownRes.status, 404, `${action} unknown id`);
    }

    // Any authenticated user may read the clock; anonymous may not.
    const playerClock = await clockOk(base, player.token, tournament.id);
    assert.equal(playerClock.clock.started, false);
    const anonClock = await fetch(`${base}/api/tournaments/${tournament.id}/clock`);
    assert.equal(anonClock.status, 401);
    const unknownClock = await fetch(`${base}/api/tournaments/no-such-id/clock`, {
      headers: { authorization: `Bearer ${admin.token}` },
    });
    assert.equal(unknownClock.status, 404);
  } finally {
    server.close();
  }
});
