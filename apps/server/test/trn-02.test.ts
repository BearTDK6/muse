import assert from 'node:assert/strict';
import test from 'node:test';
import { InMemoryAuditLogStore } from '../src/audit.ts';
import { parseAllowedEmails } from '../src/auth.ts';
import { InMemoryRegistrationStore } from '../src/registrations.ts';
import { createAppServer } from '../src/server.ts';
import { InMemoryTournamentStore } from '../src/tournaments.ts';
import { InMemoryUserStore } from '../src/users.ts';

// TRN-02 acceptance (HTTP half — the live half runs against a real
// Postgres + the real server; see docs/task-breakdown.md TRN-02):
// a second registration returns a conflict and creates no duplicate row;
// the 21st registration is rejected when the tournament is full
// (maxPlayers 20); a registration can be cancelled before the start,
// which frees the seat and allows re-registration.

const SECRET = 'trn-02-test-secret';

async function startTestServer() {
  const users = new InMemoryUserStore();
  const audit = new InMemoryAuditLogStore();
  const tournaments = new InMemoryTournamentStore();
  const registrations = new InMemoryRegistrationStore();
  const playerEmails = Array.from({ length: 25 }, (_, i) => `user${i + 1}@company.com`);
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

async function createOk(base: string, token: string, body: Record<string, unknown>) {
  const res = await fetch(`${base}/api/tournaments`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.equal(res.status, 201, JSON.stringify(body));
  return (await res.json()) as TournamentBody;
}

async function register(base: string, token: string, tournamentId: string) {
  return fetch(`${base}/api/tournaments/${tournamentId}/register`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
  });
}

async function listRegistrations(base: string, token: string, tournamentId: string) {
  const res = await fetch(`${base}/api/tournaments/${tournamentId}/registrations`, {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(res.status, 200);
  return (await res.json()) as { registrations: RegistrationBody[]; total: number };
}

test('TRN-02: a player registers; the registration carries their profile', async () => {
  const { server, base } = await startTestServer();
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const alice = await loginOk(base, 'user1@company.com');
    const tournament = await createOk(base, admin.token, { name: 'Weekly' });

    const res = await register(base, alice.token, tournament.id);
    assert.equal(res.status, 201);
    const body = (await res.json()) as RegistrationBody;
    assert.equal(body.status, 'REGISTERED');
    assert.equal(body.tournamentId, tournament.id);
    assert.equal(body.userId, alice.user['id']);
    assert.equal(typeof body.id, 'string');
    assert.equal(typeof body.registeredAt, 'string');
    const nested = body['user'] as Record<string, unknown>;
    assert.equal(nested['id'], alice.user['id']);
    assert.equal(nested['email'], undefined, 'nested profile must not expose email');

    const list = await listRegistrations(base, alice.token, tournament.id);
    assert.equal(list.total, 1);
    assert.equal(list.registrations[0]!.id, body.id);
  } finally {
    server.close();
  }
});

test('TRN-02: a second registration is a conflict and creates no duplicate row', async () => {
  const { server, base, registrations } = await startTestServer();
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const alice = await loginOk(base, 'user1@company.com');
    const tournament = await createOk(base, admin.token, { name: 'Weekly' });

    const first = await register(base, alice.token, tournament.id);
    assert.equal(first.status, 201);

    const second = await register(base, alice.token, tournament.id);
    assert.equal(second.status, 409);
    assert.equal(((await second.json()) as { error: string }).error, 'already_registered');

    // No duplicate row: the store still holds exactly one registration.
    assert.equal(await registrations.countActive(tournament.id), 1);
    const list = await listRegistrations(base, alice.token, tournament.id);
    assert.equal(list.total, 1);
  } finally {
    server.close();
  }
});

test('TRN-02: the 21st registration is rejected when the tournament is full', async () => {
  const { server, base, playerEmails } = await startTestServer();
  try {
    const admin = await loginOk(base, 'admin@company.com');
    // Default maxPlayers is 20 (PRD §Module 02).
    const tournament = await createOk(base, admin.token, { name: 'Full House' });
    assert.equal(tournament.maxPlayers, 20);

    for (let i = 0; i < 20; i++) {
      const player = await loginOk(base, playerEmails[i]!);
      const res = await register(base, player.token, tournament.id);
      assert.equal(res.status, 201, `player ${i + 1} registers`);
    }
    const list = await listRegistrations(base, admin.token, tournament.id);
    assert.equal(list.total, 20);

    const extra = await loginOk(base, playerEmails[20]!);
    const rejected = await register(base, extra.token, tournament.id);
    assert.equal(rejected.status, 409);
    assert.equal(((await rejected.json()) as { error: string }).error, 'tournament_full');
    assert.equal((await listRegistrations(base, admin.token, tournament.id)).total, 20);
  } finally {
    server.close();
  }
});

test('TRN-02: capacity honours a smaller maxPlayers; cancelling frees the seat', async () => {
  const { server, base, registrations } = await startTestServer();
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const first = await loginOk(base, 'user1@company.com');
    const second = await loginOk(base, 'user2@company.com');
    const third = await loginOk(base, 'user3@company.com');
    const tournament = await createOk(base, admin.token, { name: 'Tiny', maxPlayers: 2 });

    assert.equal((await register(base, first.token, tournament.id)).status, 201);
    assert.equal((await register(base, second.token, tournament.id)).status, 201);
    const full = await register(base, third.token, tournament.id);
    assert.equal(full.status, 409);
    assert.equal(((await full.json()) as { error: string }).error, 'tournament_full');

    // Cancelling frees the seat: the third player can now register.
    const cancel = await fetch(`${base}/api/tournaments/${tournament.id}/register`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${first.token}` },
    });
    assert.equal(cancel.status, 200);
    assert.equal(((await cancel.json()) as RegistrationBody).status, 'CANCELLED');
    assert.equal(await registrations.countActive(tournament.id), 1);

    const retry = await register(base, third.token, tournament.id);
    assert.equal(retry.status, 201);
    assert.equal(await registrations.countActive(tournament.id), 2);
  } finally {
    server.close();
  }
});

test('TRN-02: cancel requires an active registration; re-register reactivates the same row', async () => {
  const { server, base, registrations } = await startTestServer();
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const alice = await loginOk(base, 'user1@company.com');
    const tournament = await createOk(base, admin.token, { name: 'Weekly' });

    // Cancelling without registering → 404, not a silent success.
    const noReg = await fetch(`${base}/api/tournaments/${tournament.id}/register`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${alice.token}` },
    });
    assert.equal(noReg.status, 404);
    assert.equal(((await noReg.json()) as { error: string }).error, 'registration_not_found');

    const first = await register(base, alice.token, tournament.id);
    const firstBody = (await first.json()) as RegistrationBody;
    const cancel = await fetch(`${base}/api/tournaments/${tournament.id}/register`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${alice.token}` },
    });
    assert.equal(cancel.status, 200);

    // A second cancel finds nothing active any more.
    const again = await fetch(`${base}/api/tournaments/${tournament.id}/register`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${alice.token}` },
    });
    assert.equal(again.status, 404);

    // Re-registering reactivates the same row (unique constraint) and
    // the cancelled registration is not listed any more.
    const rejoin = await register(base, alice.token, tournament.id);
    assert.equal(rejoin.status, 201);
    const rejoinBody = (await rejoin.json()) as RegistrationBody;
    assert.equal(rejoinBody.id, firstBody.id);
    assert.equal(rejoinBody.status, 'REGISTERED');
    assert.equal(await registrations.countActive(tournament.id), 1);
    assert.equal((await listRegistrations(base, alice.token, tournament.id)).total, 1);
  } finally {
    server.close();
  }
});

test('TRN-02: registration closes once check-in starts; cancel closes once started', async () => {
  const { server, base, tournaments } = await startTestServer();
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const alice = await loginOk(base, 'user1@company.com');
    const bob = await loginOk(base, 'user2@company.com');
    const tournament = await createOk(base, admin.token, { name: 'Weekly' });

    // Registration is open in DRAFT and in REGISTRATION.
    await tournaments.updateStatus(tournament.id, 'REGISTRATION');
    assert.equal((await register(base, alice.token, tournament.id)).status, 201);

    // Late registration is disabled: once check-in starts, no new
    // registrations are accepted.
    await tournaments.updateStatus(tournament.id, 'CHECK_IN');
    const late = await register(base, bob.token, tournament.id);
    assert.equal(late.status, 409);
    assert.equal(((await late.json()) as { error: string }).error, 'registration_closed');

    // Cancelling is still allowed during check-in (before the start).
    const cancel = await fetch(`${base}/api/tournaments/${tournament.id}/register`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${alice.token}` },
    });
    assert.equal(cancel.status, 200);

    // Once the tournament is STARTING, cancelling is refused too.
    assert.equal((await register(base, alice.token, tournament.id)).status, 409);
    await tournaments.updateStatus(tournament.id, 'STARTING');
    const tooLate = await fetch(`${base}/api/tournaments/${tournament.id}/register`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${alice.token}` },
    });
    assert.equal(tooLate.status, 409);
    assert.equal(((await tooLate.json()) as { error: string }).error, 'registration_closed');
  } finally {
    server.close();
  }
});

test('TRN-02: unknown tournament, anonymous callers and list order', async () => {
  const { server, base } = await startTestServer();
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const alice = await loginOk(base, 'user1@company.com');
    const bob = await loginOk(base, 'user2@company.com');
    const tournament = await createOk(base, admin.token, { name: 'Weekly' });

    const missingRegister = await register(base, alice.token, 'no-such-id');
    assert.equal(missingRegister.status, 404);
    const missingCancel = await fetch(`${base}/api/tournaments/no-such-id/register`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${alice.token}` },
    });
    assert.equal(missingCancel.status, 404);
    const missingList = await fetch(`${base}/api/tournaments/no-such-id/registrations`, {
      headers: { authorization: `Bearer ${alice.token}` },
    });
    assert.equal(missingList.status, 404);

    const anonRegister = await fetch(`${base}/api/tournaments/${tournament.id}/register`, {
      method: 'POST',
    });
    assert.equal(anonRegister.status, 401);
    const anonList = await fetch(`${base}/api/tournaments/${tournament.id}/registrations`);
    assert.equal(anonList.status, 401);

    // The list is oldest first and carries each player's public profile.
    await register(base, alice.token, tournament.id);
    await register(base, bob.token, tournament.id);
    const list = await listRegistrations(base, bob.token, tournament.id);
    assert.equal(list.total, 2);
    assert.deepEqual(
      list.registrations.map((r) => r.userId),
      [alice.user['id'], bob.user['id']],
    );
    assert.deepEqual(
      list.registrations.map((r) => (r['user'] as Record<string, unknown>)['fullName']),
      ['User1', 'User2'],
    );
  } finally {
    server.close();
  }
});
