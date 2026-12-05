import assert from 'node:assert/strict';
import test from 'node:test';
import { isWhitelisted, parseAllowedEmails, signJwt, verifyJwt } from '../src/auth.ts';
import { InMemoryAuditLogStore } from '../src/audit.ts';
import { InMemoryRegistrationStore } from '../src/registrations.ts';
import { createAppServer } from '../src/server.ts';
import { InMemoryTournamentStore } from '../src/tournaments.ts';
import { InMemoryUserStore } from '../src/users.ts';

// AUTH-01 acceptance (HTTP half — the live half runs against a real
// Postgres + the real server; see docs/task-breakdown.md AUTH-01):
// whitelisted email logs in and gets a JWT; non-whitelisted email is
// rejected; GET /api/users/me requires a valid token.

const SECRET = 'auth-01-test-secret';
const NOW = 1_795_000_000;

test('AUTH-01: whitelist is case-insensitive and trims whitespace', () => {
  const allowed = parseAllowedEmails('  Alice@Company.com ,bob@company.com,,');
  assert.equal(isWhitelisted('alice@company.com', allowed), true);
  assert.equal(isWhitelisted('BOB@COMPANY.COM', allowed), true);
  assert.equal(isWhitelisted('mallory@company.com', allowed), false);
  assert.equal(isWhitelisted('carol@company.com', parseAllowedEmails(undefined)), false);
});

test('AUTH-01: JWT round-trips and carries sub/email/role/exp', () => {
  const token = signJwt(
    { sub: 'user-1', email: 'alice@company.com', role: 'PLAYER' },
    SECRET,
    3600,
    NOW,
  );
  const payload = verifyJwt(token, SECRET, NOW + 60);
  assert.equal(payload?.sub, 'user-1');
  assert.equal(payload?.email, 'alice@company.com');
  assert.equal(payload?.role, 'PLAYER');
  assert.equal(payload?.iat, NOW);
  assert.equal(payload?.exp, NOW + 3600);
});

test('AUTH-01: JWT rejects a tampered payload, a wrong secret, and an expired token', () => {
  const token = signJwt(
    { sub: 'user-1', email: 'alice@company.com', role: 'PLAYER' },
    SECRET,
    3600,
    NOW,
  );
  const [header, payload, signature] = token.split('.');
  const tamperedPayload = Buffer.from(
    JSON.stringify({ sub: 'admin', email: 'alice@company.com', role: 'ADMIN', iat: NOW, exp: NOW + 3600 }),
  ).toString('base64url');
  assert.equal(verifyJwt(`${header}.${tamperedPayload}.${signature}`, SECRET, NOW), null);
  assert.equal(verifyJwt(token, 'wrong-secret', NOW), null);
  assert.equal(verifyJwt(token, SECRET, NOW + 3601), null);
  assert.equal(verifyJwt('not.a.token', SECRET, NOW), null);
  assert.equal(verifyJwt(`${header}.${payload}.`, SECRET, NOW), null);
});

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

async function login(base: string, body: unknown) {
  return fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('AUTH-01: whitelisted email logs in, gets a JWT, and /users/me returns that user', async () => {
  const { server, base } = await startTestServer();
  try {
    const res = await login(base, { email: 'Alice@Company.com', fullName: 'Alice Nguyen' });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { token: string; user: Record<string, unknown> };
    assert.equal(typeof body.token, 'string');
    assert.equal(body.user['email'], 'alice@company.com');
    assert.equal(body.user['fullName'], 'Alice Nguyen');
    assert.equal(body.user['role'], 'PLAYER');
    assert.equal(body.user['status'], 'ACTIVE');

    const payload = verifyJwt(body.token, SECRET);
    assert.equal(payload?.sub, body.user['id']);
    assert.equal(payload?.email, 'alice@company.com');

    const me = await fetch(`${base}/api/users/me`, {
      headers: { authorization: `Bearer ${body.token}` },
    });
    assert.equal(me.status, 200);
    const meBody = (await me.json()) as Record<string, unknown>;
    assert.equal(meBody['id'], body.user['id']);
    assert.equal(meBody['email'], 'alice@company.com');

    // Second login for the same email returns the same user, not a duplicate.
    const res2 = await login(base, { email: 'alice@company.com' });
    assert.equal(res2.status, 200);
    const body2 = (await res2.json()) as { user: Record<string, unknown> };
    assert.equal(body2.user['id'], body.user['id']);
  } finally {
    server.close();
  }
});

test('AUTH-01: login derives fullName from the email when none is given', async () => {
  const { server, base } = await startTestServer();
  try {
    const res = await login(base, { email: 'bob@company.com' });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { user: Record<string, unknown> };
    assert.equal(body.user['fullName'], 'Bob');
  } finally {
    server.close();
  }
});

test('AUTH-01: non-whitelisted email is rejected with 403 not_whitelisted', async () => {
  const { server, base } = await startTestServer();
  try {
    const res = await login(base, { email: 'mallory@evil.com' });
    assert.equal(res.status, 403);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body['error'], 'not_whitelisted');
  } finally {
    server.close();
  }
});

test('AUTH-01: login validates its input (400 on missing/invalid email, invalid JSON)', async () => {
  const { server, base } = await startTestServer();
  try {
    assert.equal((await login(base, {})).status, 400);
    assert.equal((await login(base, { email: 'not-an-email' })).status, 400);
    const badJson = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{not json',
    });
    assert.equal(badJson.status, 400);
  } finally {
    server.close();
  }
});

test('AUTH-01: GET /api/users/me requires a valid token (401 without, with garbage, with expired)', async () => {
  const { server, base } = await startTestServer();
  try {
    assert.equal((await fetch(`${base}/api/users/me`)).status, 401);
    assert.equal(
      (await fetch(`${base}/api/users/me`, { headers: { authorization: 'Bearer garbage' } })).status,
      401,
    );
    const expired = signJwt(
      { sub: 'user-1', email: 'alice@company.com', role: 'PLAYER' },
      SECRET,
      -10,
      NOW,
    );
    assert.equal(
      (await fetch(`${base}/api/users/me`, { headers: { authorization: `Bearer ${expired}` } })).status,
      401,
    );
  } finally {
    server.close();
  }
});

test('AUTH-01: a disabled user cannot log in (403 account_disabled)', async () => {
  const { server, users, base } = await startTestServer();
  try {
    const res = await login(base, { email: 'bob@company.com' });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { user: Record<string, unknown> };
    await users.updateStatus(String(body.user['id']), 'DISABLED');
    const retry = await login(base, { email: 'bob@company.com' });
    assert.equal(retry.status, 403);
    assert.equal(((await retry.json()) as Record<string, unknown>)['error'], 'account_disabled');
  } finally {
    server.close();
  }
});
