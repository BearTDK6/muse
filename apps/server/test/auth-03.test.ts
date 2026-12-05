import assert from 'node:assert/strict';
import test from 'node:test';
import { InMemoryAuditLogStore } from '../src/audit.ts';
import { parseAllowedEmails } from '../src/auth.ts';
import { InMemoryRegistrationStore } from '../src/registrations.ts';
import { createAppServer } from '../src/server.ts';
import { InMemoryTournamentStore } from '../src/tournaments.ts';
import { InMemoryUserStore } from '../src/users.ts';

// AUTH-03 acceptance (HTTP half — the live half runs against a real
// Postgres + the real server; see docs/task-breakdown.md AUTH-03):
// an admin lists users and disables/enables accounts; a disabled user
// gets a clear login error; admin actions are written to `audit_logs`.

const SECRET = 'auth-03-test-secret';

async function startTestServer() {
  const users = new InMemoryUserStore();
  const audit = new InMemoryAuditLogStore();
  const server = createAppServer({
    auth: {
      jwtSecret: SECRET,
      jwtExpiresInSeconds: 3600,
      allowedEmails: parseAllowedEmails('admin@company.com,alice@company.com,bob@company.com'),
    },
    users,
    audit,
    tournaments: new InMemoryTournamentStore(),
    registrations: new InMemoryRegistrationStore(),
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address();
  if (typeof address !== 'object' || !address) throw new Error('server did not bind');
  const base = `http://127.0.0.1:${address.port}`;
  // Seed the admin directly in the store: first login always creates a
  // PLAYER, and there is no bootstrap-admin endpoint yet.
  await users.create({ email: 'admin@company.com', fullName: 'Admin', role: 'ADMIN' });
  return { server, users, audit, base };
}

async function login(base: string, email: string) {
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  return res;
}

async function loginOk(base: string, email: string) {
  const res = await login(base, email);
  assert.equal(res.status, 200, email);
  const body = (await res.json()) as { token: string; user: Record<string, unknown> };
  return body;
}

test('AUTH-03: admin lists users; players and anonymous callers are refused', async () => {
  const { server, base } = await startTestServer();
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const alice = await loginOk(base, 'alice@company.com');
    await loginOk(base, 'bob@company.com');

    const res = await fetch(`${base}/api/admin/users`, {
      headers: { authorization: `Bearer ${admin.token}` },
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { users: Array<Record<string, unknown>>; total: number };
    assert.equal(body.total, 3);
    assert.equal(body.users.length, 3);
    // Admin list shows the full user shape (email + status), unlike the
    // public profile.
    const emails = body.users.map((u) => u['email']).sort();
    assert.deepEqual(emails, ['admin@company.com', 'alice@company.com', 'bob@company.com']);
    assert.ok(body.users.every((u) => u['status'] === 'ACTIVE'));
    assert.ok(body.users.some((u) => u['role'] === 'ADMIN'));

    // Pagination: limit + offset slice the same oldest-first order.
    const page = await fetch(`${base}/api/admin/users?limit=2&offset=1`, {
      headers: { authorization: `Bearer ${admin.token}` },
    });
    assert.equal(page.status, 200);
    const pageBody = (await page.json()) as { users: Array<Record<string, unknown>>; total: number };
    assert.equal(pageBody.total, 3);
    assert.equal(pageBody.users.length, 2);
    assert.equal(pageBody.users[0]?.['email'], 'alice@company.com');

    // Invalid pagination is rejected.
    for (const q of ['?limit=0', '?limit=101', '?limit=abc', '?offset=-1', '?offset=1.5']) {
      const bad = await fetch(`${base}/api/admin/users${q}`, {
        headers: { authorization: `Bearer ${admin.token}` },
      });
      assert.equal(bad.status, 400, q);
      assert.equal(((await bad.json()) as Record<string, unknown>)['error'], 'validation_error', q);
    }

    // A player may not list users; anonymous may not either.
    const asPlayer = await fetch(`${base}/api/admin/users`, {
      headers: { authorization: `Bearer ${alice.token}` },
    });
    assert.equal(asPlayer.status, 403);
    assert.equal(((await asPlayer.json()) as Record<string, unknown>)['error'], 'forbidden');
    assert.equal((await fetch(`${base}/api/admin/users`)).status, 401);
  } finally {
    server.close();
  }
});

test('AUTH-03: admin disables a user — login fails with a clear error and the action is audited', async () => {
  const { server, audit, base } = await startTestServer();
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const bob = await loginOk(base, 'bob@company.com');

    const res = await fetch(`${base}/api/admin/users/${bob.user['id']}/status`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${admin.token}` },
      body: JSON.stringify({ status: 'DISABLED' }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body['status'], 'DISABLED');
    assert.equal(body['email'], 'bob@company.com');

    // Disabled user gets a clear login error (AUTH-01 `account_disabled`).
    const denied = await login(base, 'bob@company.com');
    assert.equal(denied.status, 403);
    const deniedBody = (await denied.json()) as Record<string, unknown>;
    assert.equal(deniedBody['error'], 'account_disabled');
    assert.match(String(deniedBody['message']), /disabled/i);

    // The action is written to the audit log.
    const entries = await audit.list();
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.action, 'user.disable');
    assert.equal(entries[0]?.actorId, admin.user['id']);
    assert.equal(entries[0]?.entity, 'User');
    assert.equal(entries[0]?.entityId, bob.user['id']);
    assert.deepEqual(entries[0]?.detail, { previousStatus: 'ACTIVE', newStatus: 'DISABLED' });

    // Re-enabling restores login and audits `user.enable`.
    const enable = await fetch(`${base}/api/admin/users/${bob.user['id']}/status`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${admin.token}` },
      body: JSON.stringify({ status: 'ACTIVE' }),
    });
    assert.equal(enable.status, 200);
    assert.equal(((await enable.json()) as Record<string, unknown>)['status'], 'ACTIVE');
    assert.equal((await login(base, 'bob@company.com')).status, 200);
    const after = await audit.list();
    assert.equal(after.length, 2);
    assert.equal(after[0]?.action, 'user.enable');
    assert.deepEqual(after[0]?.detail, { previousStatus: 'DISABLED', newStatus: 'ACTIVE' });
  } finally {
    server.close();
  }
});

test('AUTH-03: status change validates input, target and self-disable', async () => {
  const { server, audit, base } = await startTestServer();
  try {
    const admin = await loginOk(base, 'admin@company.com');
    const alice = await loginOk(base, 'alice@company.com');

    const patchStatus = (token: string | null, id: string, body: unknown) =>
      fetch(`${base}/api/admin/users/${id}/status`, {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(body),
      });

    // Players and anonymous callers cannot change status.
    assert.equal((await patchStatus(alice.token, String(alice.user['id']), { status: 'DISABLED' })).status, 403);
    assert.equal((await patchStatus(null, String(alice.user['id']), { status: 'DISABLED' })).status, 401);

    // Bad status values are rejected; unknown users 404.
    for (const bad of [{ status: 'BANNED' }, { status: 'active' }, { status: null }, {}]) {
      const res = await patchStatus(admin.token, String(alice.user['id']), bad);
      assert.equal(res.status, 400, JSON.stringify(bad));
      assert.equal(((await res.json()) as Record<string, unknown>)['error'], 'validation_error');
    }
    assert.equal(
      (await patchStatus(admin.token, '00000000-0000-0000-0000-000000000000', { status: 'DISABLED' })).status,
      404,
    );

    // An admin cannot disable their own account.
    const self = await patchStatus(admin.token, String(admin.user['id']), { status: 'DISABLED' });
    assert.equal(self.status, 403);
    assert.equal(((await self.json()) as Record<string, unknown>)['error'], 'cannot_disable_self');

    // A no-op (same status) succeeds without writing an audit row.
    const noop = await patchStatus(admin.token, String(alice.user['id']), { status: 'ACTIVE' });
    assert.equal(noop.status, 200);
    assert.equal(((await noop.json()) as Record<string, unknown>)['status'], 'ACTIVE');
    assert.equal((await audit.list()).length, 0);
  } finally {
    server.close();
  }
});
