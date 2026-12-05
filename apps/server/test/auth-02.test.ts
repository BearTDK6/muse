import assert from 'node:assert/strict';
import test from 'node:test';
import { parseAllowedEmails } from '../src/auth.ts';
import { InMemoryAuditLogStore } from '../src/audit.ts';
import { InMemoryRegistrationStore } from '../src/registrations.ts';
import { createAppServer } from '../src/server.ts';
import { InMemoryTournamentStore } from '../src/tournaments.ts';
import { InMemoryUserStore } from '../src/users.ts';

// AUTH-02 acceptance (HTTP half — the live half runs against a real
// Postgres + the real server; see docs/task-breakdown.md AUTH-02):
// a player can update nickname/avatar (and fullName/department);
// email is immutable.

const SECRET = 'auth-02-test-secret';

async function startTestServer() {
  const users = new InMemoryUserStore();
  const server = createAppServer({
    auth: {
      jwtSecret: SECRET,
      jwtExpiresInSeconds: 3600,
      allowedEmails: parseAllowedEmails('alice@company.com,bob@company.com'),
    },
    users,
    audit: new InMemoryAuditLogStore(),
    tournaments: new InMemoryTournamentStore(),
    registrations: new InMemoryRegistrationStore(),
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address();
  if (typeof address !== 'object' || !address) throw new Error('server did not bind');
  const base = `http://127.0.0.1:${address.port}`;
  return { server, users, base };
}

async function login(base: string, email: string) {
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { token: string; user: Record<string, unknown> };
  return body;
}

async function patchMe(base: string, token: string | null, body: unknown) {
  return fetch(`${base}/api/users/me`, {
    method: 'PATCH',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

test('AUTH-02: PATCH /api/users/me updates nickname, avatarUrl, department and fullName', async () => {
  const { server, base } = await startTestServer();
  try {
    const { token, user } = await login(base, 'alice@company.com');
    const res = await patchMe(base, token, {
      nickname: '  Ace  ',
      avatarUrl: 'https://cdn.company.com/avatars/alice.png',
      department: ' Engineering ',
      fullName: 'Alice Tran',
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body['id'], user['id']);
    assert.equal(body['email'], 'alice@company.com');
    assert.equal(body['nickname'], 'Ace');
    assert.equal(body['avatarUrl'], 'https://cdn.company.com/avatars/alice.png');
    assert.equal(body['department'], 'Engineering');
    assert.equal(body['fullName'], 'Alice Tran');

    // The update persists: GET /me shows the new profile.
    const me = await fetch(`${base}/api/users/me`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const meBody = (await me.json()) as Record<string, unknown>;
    assert.equal(meBody['nickname'], 'Ace');
    assert.equal(meBody['department'], 'Engineering');
  } finally {
    server.close();
  }
});

test('AUTH-02: email is immutable — an email field in the PATCH body is ignored', async () => {
  const { server, base } = await startTestServer();
  try {
    const { token } = await login(base, 'alice@company.com');
    const res = await patchMe(base, token, {
      nickname: 'Ace',
      email: 'mallory@evil.com',
      role: 'ADMIN',
      status: 'DISABLED',
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body['email'], 'alice@company.com');
    assert.equal(body['nickname'], 'Ace');
    assert.equal(body['role'], 'PLAYER');
    assert.equal(body['status'], 'ACTIVE');
  } finally {
    server.close();
  }
});

test('AUTH-02: PATCH with null clears nickname, avatarUrl and department', async () => {
  const { server, base } = await startTestServer();
  try {
    const { token } = await login(base, 'alice@company.com');
    await patchMe(base, token, {
      nickname: 'Ace',
      avatarUrl: 'https://cdn.company.com/a.png',
      department: 'Engineering',
    });
    const res = await patchMe(base, token, { nickname: null, avatarUrl: null, department: null });
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body['nickname'], null);
    assert.equal(body['avatarUrl'], null);
    assert.equal(body['department'], null);
    assert.equal(body['fullName'], 'Alice');
  } finally {
    server.close();
  }
});

test('AUTH-02: PATCH validates its input and leaves the profile unchanged on failure', async () => {
  const { server, base } = await startTestServer();
  try {
    const { token } = await login(base, 'alice@company.com');
    const bad: Array<[unknown, string]> = [
      [{}, 'no updatable fields'],
      [{ nickname: '' }, 'empty nickname'],
      [{ nickname: 'x'.repeat(31) }, 'nickname too long'],
      [{ nickname: 42 }, 'non-string nickname'],
      [{ avatarUrl: 'not a url' }, 'avatarUrl not a URL'],
      [{ avatarUrl: 'ftp://cdn.company.com/a.png' }, 'avatarUrl wrong scheme'],
      [{ avatarUrl: 'https://cdn.company.com/' + 'a'.repeat(2048) }, 'avatarUrl too long'],
      [{ department: '' }, 'empty department'],
      [{ department: 'x'.repeat(101) }, 'department too long'],
      [{ fullName: '' }, 'empty fullName'],
      [{ fullName: null }, 'null fullName'],
      [{ fullName: 'x'.repeat(101) }, 'fullName too long'],
    ];
    for (const [body, label] of bad) {
      const res = await patchMe(base, token, body);
      assert.equal(res.status, 400, label);
      assert.equal(((await res.json()) as Record<string, unknown>)['error'], 'validation_error', label);
    }
    const badJson = await fetch(`${base}/api/users/me`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: '{not json',
    });
    assert.equal(badJson.status, 400);

    // Nothing was written by the failed patches.
    const me = await fetch(`${base}/api/users/me`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const meBody = (await me.json()) as Record<string, unknown>;
    assert.equal(meBody['nickname'], null);
    assert.equal(meBody['avatarUrl'], null);
    assert.equal(meBody['department'], null);
    assert.equal(meBody['fullName'], 'Alice');
  } finally {
    server.close();
  }
});

test('AUTH-02: PATCH /api/users/me requires a valid token', async () => {
  const { server, base } = await startTestServer();
  try {
    assert.equal((await patchMe(base, null, { nickname: 'Ace' })).status, 401);
    assert.equal((await patchMe(base, 'garbage', { nickname: 'Ace' })).status, 401);
  } finally {
    server.close();
  }
});

test('AUTH-02: GET /api/users/:id returns a public profile without email or status', async () => {
  const { server, base } = await startTestServer();
  try {
    const alice = await login(base, 'alice@company.com');
    const bob = await login(base, 'bob@company.com');
    await patchMe(base, bob.token, { nickname: 'Bobby', department: 'Design' });

    const res = await fetch(`${base}/api/users/${bob.user['id']}`, {
      headers: { authorization: `Bearer ${alice.token}` },
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body['id'], bob.user['id']);
    assert.equal(body['fullName'], 'Bob');
    assert.equal(body['nickname'], 'Bobby');
    assert.equal(body['department'], 'Design');
    assert.equal('email' in body, false);
    assert.equal('status' in body, false);

    assert.equal(
      (await fetch(`${base}/api/users/00000000-0000-0000-0000-000000000000`, {
        headers: { authorization: `Bearer ${alice.token}` },
      })).status,
      404,
    );
    assert.equal((await fetch(`${base}/api/users/${bob.user['id']}`)).status, 401);
  } finally {
    server.close();
  }
});
