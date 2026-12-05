import assert from 'node:assert/strict';
import test from 'node:test';
import { InMemoryAuditLogStore } from '../src/audit.ts';
import { parseAllowedEmails } from '../src/auth.ts';
import { InMemoryRegistrationStore } from '../src/registrations.ts';
import { createAppServer } from '../src/server.ts';
import { InMemoryTournamentStore } from '../src/tournaments.ts';
import { InMemoryUserStore } from '../src/users.ts';

// TRN-03 acceptance (HTTP half — the live half runs against a real
// Postgres + the real server; see docs/task-breakdown.md TRN-03):
// only registered players can check in; the waiting-room countdown
// runs on server time, not browser time.

const SECRET = 'trn-03-test-secret';

async function startTestServer() {
  const users = new InMemoryUserStore();
  const audit = new InMemoryAuditLogStore();
  const tournaments = new InMemoryTournamentStore();
  const registrations = new InMemoryRegistrationStore();
  const playerEmails = Array.from({ length: 5 }, (_, i) => `user${i + 1}@company.com`);
  const server = createAppServer({
    auth: {
      jwtSecret: SECRET,
      jwtExpiresInSeconds: 3600,
      allowedEmails: parseAllowedEmails(['admin@company.com', ...playerEmails].join(',')),
    },
    users,
    audit,
    tournaments,
    registrations,
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address();
  if (typeof address !== 'object' || !address) throw new Error('server did not bind');
  const base = `http://127.0.0.1:${address.port}`;
  // Seed the admin directly in the store: first login always creates a
  // PLAYER, and there is no bootstrap-admin endpoint yet.
  await users.create({ email: 'admin@company.com', fullName: 'Admin', role: 'ADMIN' });
  return { server, users, tournaments, registrations, base, playerEmails };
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

type TournamentBody = Record<string, unknown> & { id: string };
type RegistrationBody = Record<string, unknown> & { id: string; status: string; userId: string };
type WaitingRoomBody = Record<string, unknown> & {
  tournament: TournamentBody;
  serverTime: string;
  startsAt: string | null;
  participants: RegistrationBody[];
  registeredCount: number;
  checkedInCount: number;
  total: number;
  seatsLeft: number;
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
  return (await res.json()) as RegistrationBody;
}

async function checkIn(base: string, token: string, tournamentId: string) {
  return fetch(`${base}/api/tournaments/${tournamentId}/checkin`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
  });
}

async function waitingRoomOk(base: string, token: string, tournamentId: string) {
  const res = await fetch(`${base}/api/tournaments/${tournamentId}/waiting-room`, {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(res.status, 200);
  return (await res.json()) as WaitingRoomBody;
}

test('TRN-03: a registered player checks in and shows as ready in the waiting room', async () => {
  const { server, base, registrations } = await startTestServer();
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const alice = await loginOk(base, 'user1@company.com');
    const bob = await loginOk(base, 'user2@company.com');
    const tournament = await createOk(base, admin.token, {
      name: 'Weekly',
      startsAt: new Date(Date.now() + 3600_000).toISOString(),
    });

    const aliceReg = await registerOk(base, alice.token, tournament.id);
    await registerOk(base, bob.token, tournament.id);

    const res = await checkIn(base, alice.token, tournament.id);
    assert.equal(res.status, 200);
    const body = (await res.json()) as RegistrationBody;
    assert.equal(body.id, aliceReg.id, 'check-in updates the same row, no new registration');
    assert.equal(body.status, 'CHECKED_IN');
    assert.equal(body.userId, alice.user['id']);
    assert.equal((body['user'] as Record<string, unknown>)['id'], alice.user['id']);
    assert.equal(await registrations.countActive(tournament.id), 2, 'check-in keeps the seat');

    const room = await waitingRoomOk(base, alice.token, tournament.id);
    assert.equal(room.total, 2);
    assert.equal(room.checkedInCount, 1);
    assert.equal(room.registeredCount, 1);
    assert.equal(room.seatsLeft, tournament.maxPlayers - 2);
    assert.equal(room.participants[0]!.status, 'CHECKED_IN');
    assert.equal(room.participants[1]!.status, 'REGISTERED');
    assert.equal(
      (room.participants[0]!['user'] as Record<string, unknown>)['fullName'],
      'User1',
    );
  } finally {
    server.close();
  }
});

test('TRN-03: only registered players can check in', async () => {
  const { server, base, registrations } = await startTestServer();
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const alice = await loginOk(base, 'user1@company.com');
    const bob = await loginOk(base, 'user2@company.com');
    const tournament = await createOk(base, admin.token, { name: 'Weekly' });

    // Bob never registered → 409, and no row is created for him.
    const denied = await checkIn(base, bob.token, tournament.id);
    assert.equal(denied.status, 409);
    assert.equal(((await denied.json()) as { error: string }).error, 'not_registered');
    assert.equal(await registrations.countActive(tournament.id), 0);
    assert.equal(await registrations.findActive(tournament.id, bob.user['id'] as string), null);

    // A cancelled registration is not an active one either.
    await registerOk(base, alice.token, tournament.id);
    const cancel = await fetch(`${base}/api/tournaments/${tournament.id}/register`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${alice.token}` },
    });
    assert.equal(cancel.status, 200);
    const afterCancel = await checkIn(base, alice.token, tournament.id);
    assert.equal(afterCancel.status, 409);
    assert.equal(((await afterCancel.json()) as { error: string }).error, 'not_registered');

    // Re-registering restores the right to check in.
    await registerOk(base, alice.token, tournament.id);
    assert.equal((await checkIn(base, alice.token, tournament.id)).status, 200);
  } finally {
    server.close();
  }
});

test('TRN-03: checking in twice is a conflict and changes nothing', async () => {
  const { server, base, registrations } = await startTestServer();
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const alice = await loginOk(base, 'user1@company.com');
    const tournament = await createOk(base, admin.token, { name: 'Weekly' });
    await registerOk(base, alice.token, tournament.id);

    assert.equal((await checkIn(base, alice.token, tournament.id)).status, 200);
    const second = await checkIn(base, alice.token, tournament.id);
    assert.equal(second.status, 409);
    assert.equal(((await second.json()) as { error: string }).error, 'already_checked_in');
    assert.equal(await registrations.countActive(tournament.id), 1);
    const active = await registrations.findActive(tournament.id, alice.user['id'] as string);
    assert.equal(active?.status, 'CHECKED_IN');
  } finally {
    server.close();
  }
});

test('TRN-03: check-in is open during CHECK_IN but closed once starting', async () => {
  const { server, base, tournaments } = await startTestServer();
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const alice = await loginOk(base, 'user1@company.com');
    const bob = await loginOk(base, 'user2@company.com');
    const tournament = await createOk(base, admin.token, { name: 'Weekly' });
    await registerOk(base, alice.token, tournament.id);
    await registerOk(base, bob.token, tournament.id);

    await tournaments.updateStatus(tournament.id, 'CHECK_IN');
    assert.equal((await checkIn(base, alice.token, tournament.id)).status, 200);

    await tournaments.updateStatus(tournament.id, 'STARTING');
    const tooLate = await checkIn(base, bob.token, tournament.id);
    assert.equal(tooLate.status, 409);
    assert.equal(((await tooLate.json()) as { error: string }).error, 'checkin_closed');
  } finally {
    server.close();
  }
});

test('TRN-03: the waiting room reports server time; countdown derives from it', async () => {
  const { server, base } = await startTestServer();
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const alice = await loginOk(base, 'user1@company.com');
    const startsAt = new Date(Date.now() + 3600_000);
    const tournament = await createOk(base, admin.token, {
      name: 'Weekly',
      startsAt: startsAt.toISOString(),
    });

    const before = Date.now();
    const room = await waitingRoomOk(base, alice.token, tournament.id);
    const after = Date.now();

    // serverTime is the server clock at response time: it must fall
    // inside the request window (a browser clock is never consulted).
    const serverMs = Date.parse(room.serverTime);
    assert.ok(!Number.isNaN(serverMs), 'serverTime must parse as a date');
    assert.ok(serverMs >= before - 1000 && serverMs <= after + 1000);
    assert.equal(room.startsAt, startsAt.toISOString());
    assert.equal(room.tournament.id, tournament.id);
    assert.equal(room.tournament.status, 'DRAFT');
    assert.equal(room.tournament.maxPlayers, 20);

    // The countdown a client shows is startsAt minus serverTime — here
    // ~1 hour, not whatever the local clock would say.
    const countdownMs = Date.parse(room.startsAt!) - serverMs;
    assert.ok(countdownMs > 3500_000 && countdownMs <= 3600_000);

    // No start time set yet → no countdown.
    const noStart = await createOk(base, admin.token, { name: 'No start yet' });
    const room2 = await waitingRoomOk(base, alice.token, noStart.id);
    assert.equal(room2.startsAt, null);
    assert.equal(room2.total, 0);
    assert.equal(room2.checkedInCount, 0);
    assert.equal(room2.seatsLeft, 20);
  } finally {
    server.close();
  }
});

test('TRN-03: unknown tournament, anonymous callers and waiting-room order', async () => {
  const { server, base } = await startTestServer();
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const alice = await loginOk(base, 'user1@company.com');
    const bob = await loginOk(base, 'user2@company.com');
    const tournament = await createOk(base, admin.token, { name: 'Weekly' });

    const missingCheckin = await checkIn(base, alice.token, 'no-such-id');
    assert.equal(missingCheckin.status, 404);
    const missingRoom = await fetch(`${base}/api/tournaments/no-such-id/waiting-room`, {
      headers: { authorization: `Bearer ${alice.token}` },
    });
    assert.equal(missingRoom.status, 404);

    const anonCheckin = await fetch(`${base}/api/tournaments/${tournament.id}/checkin`, {
      method: 'POST',
    });
    assert.equal(anonCheckin.status, 401);
    const anonRoom = await fetch(`${base}/api/tournaments/${tournament.id}/waiting-room`);
    assert.equal(anonRoom.status, 401);

    // Participants are oldest first; cancelled registrations are absent.
    await registerOk(base, alice.token, tournament.id);
    await registerOk(base, bob.token, tournament.id);
    await checkIn(base, bob.token, tournament.id);
    const cancel = await fetch(`${base}/api/tournaments/${tournament.id}/register`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${alice.token}` },
    });
    assert.equal(cancel.status, 200);
    const room = await waitingRoomOk(base, bob.token, tournament.id);
    assert.equal(room.total, 1);
    assert.equal(room.participants[0]!.userId, bob.user['id']);
    assert.equal(room.participants[0]!.status, 'CHECKED_IN');
    assert.equal(room.checkedInCount, 1);
    assert.equal(room.registeredCount, 0);
  } finally {
    server.close();
  }
});
