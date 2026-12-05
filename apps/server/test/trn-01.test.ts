import assert from 'node:assert/strict';
import test from 'node:test';
import { InMemoryAuditLogStore } from '../src/audit.ts';
import { parseAllowedEmails } from '../src/auth.ts';
import { InMemoryRegistrationStore } from '../src/registrations.ts';
import { createAppServer } from '../src/server.ts';
import { InMemoryTournamentStore } from '../src/tournaments.ts';
import { InMemoryUserStore } from '../src/users.ts';

// TRN-01 acceptance (HTTP half — the live half runs against a real
// Postgres + the real server; see docs/task-breakdown.md TRN-01):
// an admin creates a tournament with PRD defaults; validation rejects
// max players > 20 or starting chips <= 0; admin edits a DRAFT
// tournament; any authenticated user can list / read tournaments.

const SECRET = 'trn-01-test-secret';

async function startTestServer() {
  const users = new InMemoryUserStore();
  const audit = new InMemoryAuditLogStore();
  const tournaments = new InMemoryTournamentStore();
  const registrations = new InMemoryRegistrationStore();
  const server = createAppServer({
    auth: {
      jwtSecret: SECRET,
      jwtExpiresInSeconds: 3600,
      allowedEmails: parseAllowedEmails('admin@company.com,alice@company.com,bob@company.com'),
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
  return { server, users, tournaments, base };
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

async function createOk(base: string, token: string, body: Record<string, unknown>) {
  const res = await fetch(`${base}/api/tournaments`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.equal(res.status, 201, JSON.stringify(body));
  return (await res.json()) as TournamentBody;
}

test('TRN-01: admin creates a tournament with PRD defaults', async () => {
  const { server, base } = await startTestServer();
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const created = await createOk(base, admin.token, { name: 'Company Weekly Poker' });
    assert.equal(created.status, 'DRAFT');
    assert.equal(created.maxPlayers, 20);
    assert.equal(created.startingChips, 10000);
    assert.equal(created.smallBlind, 50);
    assert.equal(created.bigBlind, 100);
    assert.equal(created.blindInterval, 10);
    assert.equal(created.description, null);
    assert.equal(created.startsAt, null);
    assert.equal(created.createdById, admin.user['id']);
    assert.ok(typeof created.id === 'string' && created.id.length > 0);
    assert.ok(typeof created.createdAt === 'string');
  } finally {
    server.close();
  }
});

test('TRN-01: admin creates a tournament with an explicit config', async () => {
  const { server, base } = await startTestServer();
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const created = await createOk(base, admin.token, {
      name: 'Friday Freezeout',
      description: 'Weekly Friday game',
      maxPlayers: 12,
      startingChips: 5000,
      smallBlind: 25,
      bigBlind: 50,
      blindInterval: 15,
      startsAt: '2027-01-08T18:00:00.000Z',
    });
    assert.equal(created.maxPlayers, 12);
    assert.equal(created.startingChips, 5000);
    assert.equal(created.smallBlind, 25);
    assert.equal(created.bigBlind, 50);
    assert.equal(created.blindInterval, 15);
    assert.equal(created.description, 'Weekly Friday game');
    assert.equal(created.startsAt, '2027-01-08T18:00:00.000Z');
  } finally {
    server.close();
  }
});

test('TRN-01: validation rejects bad config; players and anonymous callers are refused', async () => {
  const { server, base } = await startTestServer();
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const alice = await loginOk(base, 'alice@company.com');

    const bad: Array<[Record<string, unknown>, string]> = [
      // Acceptance: max players > 20 and starting chips <= 0 are rejected.
      [{ name: 'T', maxPlayers: 21 }, 'maxPlayers 21'],
      [{ name: 'T', startingChips: 0 }, 'startingChips 0'],
      [{ name: 'T', startingChips: -100 }, 'startingChips negative'],
      [{ name: 'T', maxPlayers: 1 }, 'maxPlayers 1 (min 2)'],
      [{ name: 'T', smallBlind: 0 }, 'smallBlind 0'],
      [{ name: 'T', bigBlind: 25, smallBlind: 50 }, 'bigBlind below smallBlind'],
      [{ name: 'T', blindInterval: 0 }, 'blindInterval 0'],
      [{ name: 'T', blindInterval: 121 }, 'blindInterval 121'],
      [{ maxPlayers: 10 }, 'missing name'],
      [{ name: '   ' }, 'blank name'],
      [{ name: 'T', startsAt: 'not-a-date' }, 'startsAt garbage'],
      [{ name: 'T', maxPlayers: 10.5 }, 'maxPlayers non-integer'],
    ];
    for (const [body, label] of bad) {
      const res = await fetch(`${base}/api/tournaments`, {
        method: 'POST',
        headers: { authorization: `Bearer ${admin.token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 400, label);
      const err = (await res.json()) as { error: string };
      assert.equal(err.error, 'validation_error', label);
    }

    // Nothing above was stored: the list is still empty.
    const list = await fetch(`${base}/api/tournaments`, {
      headers: { authorization: `Bearer ${admin.token}` },
    });
    const listBody = (await list.json()) as { total: number };
    assert.equal(listBody.total, 0);

    // A player may not create; anonymous may not create.
    const playerRes = await fetch(`${base}/api/tournaments`, {
      method: 'POST',
      headers: { authorization: `Bearer ${alice.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'T' }),
    });
    assert.equal(playerRes.status, 403);
    const anonRes = await fetch(`${base}/api/tournaments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'T' }),
    });
    assert.equal(anonRes.status, 401);
  } finally {
    server.close();
  }
});

test('TRN-01: list + read tournaments, paginated, any authenticated user', async () => {
  const { server, base } = await startTestServer();
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const alice = await loginOk(base, 'alice@company.com');
    const first = await createOk(base, admin.token, { name: 'First' });
    const second = await createOk(base, admin.token, { name: 'Second' });
    await createOk(base, admin.token, { name: 'Third' });

    // A player can list and read, oldest first.
    const list = await fetch(`${base}/api/tournaments`, {
      headers: { authorization: `Bearer ${alice.token}` },
    });
    assert.equal(list.status, 200);
    const listBody = (await list.json()) as { tournaments: TournamentBody[]; total: number };
    assert.equal(listBody.total, 3);
    assert.deepEqual(
      listBody.tournaments.map((t) => t.name),
      ['First', 'Second', 'Third'],
    );

    const page = await fetch(`${base}/api/tournaments?limit=2&offset=1`, {
      headers: { authorization: `Bearer ${admin.token}` },
    });
    const pageBody = (await page.json()) as { tournaments: TournamentBody[]; total: number };
    assert.equal(pageBody.total, 3);
    assert.deepEqual(
      pageBody.tournaments.map((t) => t.name),
      ['Second', 'Third'],
    );

    const badPage = await fetch(`${base}/api/tournaments?limit=0`, {
      headers: { authorization: `Bearer ${admin.token}` },
    });
    assert.equal(badPage.status, 400);

    const one = await fetch(`${base}/api/tournaments/${second.id}`, {
      headers: { authorization: `Bearer ${alice.token}` },
    });
    assert.equal(one.status, 200);
    assert.equal(((await one.json()) as TournamentBody).name, 'Second');

    const missing = await fetch(`${base}/api/tournaments/no-such-id`, {
      headers: { authorization: `Bearer ${admin.token}` },
    });
    assert.equal(missing.status, 404);

    const anon = await fetch(`${base}/api/tournaments`);
    assert.equal(anon.status, 401);
    assert.equal(first.id.length > 0, true);
  } finally {
    server.close();
  }
});

test('TRN-01: admin edits a DRAFT tournament; other callers and states are refused', async () => {
  const { server, tournaments, base } = await startTestServer();
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const alice = await loginOk(base, 'alice@company.com');
    const created = await createOk(base, admin.token, { name: 'Draft Game', maxPlayers: 10 });

    const patched = await fetch(`${base}/api/tournaments/${created.id}`, {
      method: 'PATCH',
      headers: { authorization: `Bearer ${admin.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Renamed Game', maxPlayers: 16, description: null }),
    });
    assert.equal(patched.status, 200);
    const patchedBody = (await patched.json()) as TournamentBody;
    assert.equal(patchedBody.name, 'Renamed Game');
    assert.equal(patchedBody.maxPlayers, 16);
    assert.equal(patchedBody.description, null);
    // Untouched fields keep their values.
    assert.equal(patchedBody.startingChips, 10000);
    assert.equal(patchedBody.status, 'DRAFT');

    // Invalid patch is rejected and changes nothing.
    const bad = await fetch(`${base}/api/tournaments/${created.id}`, {
      method: 'PATCH',
      headers: { authorization: `Bearer ${admin.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ maxPlayers: 25 }),
    });
    assert.equal(bad.status, 400);
    const after = await tournaments.findById(created.id);
    assert.equal(after?.maxPlayers, 16);

    // Cross-field rule on merged values: raising smallBlind above the
    // current bigBlind is rejected.
    const cross = await fetch(`${base}/api/tournaments/${created.id}`, {
      method: 'PATCH',
      headers: { authorization: `Bearer ${admin.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ smallBlind: 200 }),
    });
    assert.equal(cross.status, 400);

    // `status` in the body is ignored (lifecycle endpoints own it).
    const statusPatch = await fetch(`${base}/api/tournaments/${created.id}`, {
      method: 'PATCH',
      headers: { authorization: `Bearer ${admin.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'CANCELLED', name: 'Still Draft' }),
    });
    assert.equal(statusPatch.status, 200);
    assert.equal(((await statusPatch.json()) as TournamentBody).status, 'DRAFT');

    // A player may not edit; unknown id → 404; empty patch → 400.
    const playerPatch = await fetch(`${base}/api/tournaments/${created.id}`, {
      method: 'PATCH',
      headers: { authorization: `Bearer ${alice.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Nope' }),
    });
    assert.equal(playerPatch.status, 403);
    const missingPatch = await fetch(`${base}/api/tournaments/no-such-id`, {
      method: 'PATCH',
      headers: { authorization: `Bearer ${admin.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Nope' }),
    });
    assert.equal(missingPatch.status, 404);
    const emptyPatch = await fetch(`${base}/api/tournaments/${created.id}`, {
      method: 'PATCH',
      headers: { authorization: `Bearer ${admin.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(emptyPatch.status, 400);

    // Once the tournament leaves DRAFT, edits are refused with 409.
    await tournaments.updateStatus(created.id, 'REGISTRATION');
    const locked = await fetch(`${base}/api/tournaments/${created.id}`, {
      method: 'PATCH',
      headers: { authorization: `Bearer ${admin.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Too late' }),
    });
    assert.equal(locked.status, 409);
    const lockedBody = (await locked.json()) as { error: string };
    assert.equal(lockedBody.error, 'tournament_not_editable');
  } finally {
    server.close();
  }
});
