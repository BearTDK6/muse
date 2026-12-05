import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import test from 'node:test';
import { io, type Socket } from 'socket.io-client';
import { InMemoryAuditLogStore } from '../src/audit.ts';
import { parseAllowedEmails } from '../src/auth.ts';
import {
  corsHeadersForOrigin,
  corsPreflightHeaders,
  createSocketCorsChecker,
  DEFAULT_ALLOWED_ORIGINS,
  isOriginAllowed,
  normalizeOrigin,
  parseAllowedOrigins,
  resolveAllowedOrigins,
} from '../src/cors.ts';
import { InMemoryRegistrationStore } from '../src/registrations.ts';
import { createAppServer } from '../src/server.ts';
import { InMemoryTableStore } from '../src/tables.ts';
import { InMemoryTournamentStore } from '../src/tournaments.ts';
import { InMemoryUserStore } from '../src/users.ts';

// CORS allowlist (issue #58 — follow-up QA-03):
// - only origins on the allowlist get CORS headers (REST) / a WS
//   handshake (gateway); any other browser origin is refused;
// - a request with no `Origin` header is not a browser cross-origin
//   request and passes through.

const SECRET = 'cors-test-secret';
const EMAILS = 'admin@company.com';
const ALLOWLIST = ['http://localhost:3000', 'https://poker.example.com'];
const EVIL = 'https://evil.example';

interface Headers {
  [name: string]: string | undefined;
}

async function rawRequest(
  base: string,
  path: string,
  options: { method?: string; headers?: Record<string, string> } = {},
): Promise<{ status: number; headers: Headers; body: string }> {
  const url = new URL(`${base}${path}`);
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method: options.method ?? 'GET',
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const headers: Headers = {};
          for (const [name, value] of Object.entries(res.headers)) {
            headers[name] = Array.isArray(value) ? value.join(', ') : value;
          }
          resolve({ status: res.statusCode ?? 0, headers, body: Buffer.concat(chunks).toString('utf8') });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

async function startTestServer(corsAllowedOrigins?: string[]) {
  const users = new InMemoryUserStore();
  const audit = new InMemoryAuditLogStore();
  const tournaments = new InMemoryTournamentStore();
  const registrations = new InMemoryRegistrationStore();
  const tables = new InMemoryTableStore();
  const server = createAppServer({
    auth: {
      jwtSecret: SECRET,
      jwtExpiresInSeconds: 3600,
      allowedEmails: parseAllowedEmails(EMAILS),
    },
    users,
    audit,
    tournaments,
    registrations,
    tables,
    corsAllowedOrigins,
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address();
  if (typeof address !== 'object' || !address) throw new Error('server did not bind');
  const base = `http://127.0.0.1:${address.port}`;
  await users.create({ email: 'admin@company.com', fullName: 'Admin', role: 'ADMIN' });
  return { server, base };
}

async function loginToken(base: string, email: string): Promise<string> {
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200, email);
  const body = (await res.json()) as { token: string };
  return body.token;
}

function connect(base: string, token: string, origin?: string): Socket {
  return io(base, {
    auth: { token },
    transports: ['websocket'],
    reconnection: false,
    ...(origin === undefined ? {} : { extraHeaders: { origin } }),
  });
}

function awaitConnect(socket: Socket): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (socket.connected) {
      resolve();
      return;
    }
    const timer = setTimeout(() => reject(new Error('connect timed out')), 10_000);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve();
    });
    socket.once('connect_error', (err: Error) => {
      clearTimeout(timer);
      reject(new Error(`connect_error: ${err.message}`));
    });
  });
}

function awaitConnectError(socket: Socket): Promise<Error> {
  return new Promise<Error>((resolve, reject) => {
    if (socket.connected) {
      reject(new Error('connected, expected a CORS rejection'));
      return;
    }
    const timer = setTimeout(() => reject(new Error('no connect_error within 10s')), 10_000);
    socket.once('connect_error', (err: Error) => {
      clearTimeout(timer);
      resolve(err);
    });
    socket.once('connect', () => {
      clearTimeout(timer);
      reject(new Error('connected, expected a CORS rejection'));
    });
  });
}

test('cors: normalizeOrigin accepts bare http(s) origins and rejects the rest', () => {
  assert.equal(normalizeOrigin('http://localhost:3000'), 'http://localhost:3000');
  assert.equal(normalizeOrigin('https://poker.example.com/'), 'https://poker.example.com');
  assert.equal(normalizeOrigin('HTTPS://Poker.Example.COM'), 'https://poker.example.com');
  assert.equal(normalizeOrigin('http://localhost:3000/'), 'http://localhost:3000');
  assert.equal(normalizeOrigin('http://localhost:3000/app'), null);
  assert.equal(normalizeOrigin('https://poker.example.com/?x=1'), null);
  assert.equal(normalizeOrigin('https://poker.example.com/#frag'), null);
  assert.equal(normalizeOrigin('https://user:pass@poker.example.com'), null);
  assert.equal(normalizeOrigin('ftp://poker.example.com'), null);
  assert.equal(normalizeOrigin('file:///etc/passwd'), null);
  assert.equal(normalizeOrigin('not a url'), null);
  assert.equal(normalizeOrigin(''), null);
  assert.equal(normalizeOrigin('   '), null);
});

test('cors: parseAllowedOrigins splits, trims, dedupes and drops junk', () => {
  assert.deepEqual(parseAllowedOrigins(undefined), []);
  assert.deepEqual(parseAllowedOrigins(''), []);
  assert.deepEqual(parseAllowedOrigins('  , ,'), []);
  assert.deepEqual(
    parseAllowedOrigins('http://localhost:3000, https://poker.example.com/,http://localhost:3000, ftp://x, bogus'),
    ['http://localhost:3000', 'https://poker.example.com'],
  );
});

test('cors: resolveAllowedOrigins falls back to the dev default', () => {
  assert.deepEqual(resolveAllowedOrigins(undefined), [...DEFAULT_ALLOWED_ORIGINS]);
  assert.deepEqual(resolveAllowedOrigins(''), [...DEFAULT_ALLOWED_ORIGINS]);
  assert.deepEqual(resolveAllowedOrigins('ftp://x, bogus'), [...DEFAULT_ALLOWED_ORIGINS]);
  assert.deepEqual(resolveAllowedOrigins('https://poker.example.com'), ['https://poker.example.com']);
  assert.deepEqual(DEFAULT_ALLOWED_ORIGINS, ['http://localhost:3000', 'http://127.0.0.1:3000']);
});

test('cors: isOriginAllowed — no origin passes, listed passes, others fail', () => {
  assert.equal(isOriginAllowed(undefined, ALLOWLIST), true);
  assert.equal(isOriginAllowed('', ALLOWLIST), true);
  assert.equal(isOriginAllowed('http://localhost:3000', ALLOWLIST), true);
  assert.equal(isOriginAllowed('http://localhost:3000/', ALLOWLIST), true);
  assert.equal(isOriginAllowed('HTTPS://POKER.EXAMPLE.COM', ALLOWLIST), true);
  assert.equal(isOriginAllowed(EVIL, ALLOWLIST), false);
  assert.equal(isOriginAllowed('http://localhost:3001', ALLOWLIST), false);
  assert.equal(isOriginAllowed('not a url', ALLOWLIST), false);
  assert.equal(isOriginAllowed('http://localhost:3000/app', ALLOWLIST), false);
});

test('cors: REST headers — allowed origin echoed, others get nothing', () => {
  const headers = corsHeadersForOrigin('https://poker.example.com', ALLOWLIST);
  assert.equal(headers?.['access-control-allow-origin'], 'https://poker.example.com');
  assert.equal(headers?.['access-control-allow-credentials'], 'true');
  assert.equal(headers?.vary, 'Origin');
  assert.equal(corsHeadersForOrigin(EVIL, ALLOWLIST), null);
  assert.equal(corsHeadersForOrigin(undefined, ALLOWLIST), null);

  const preflight = corsPreflightHeaders('http://localhost:3000', ALLOWLIST);
  assert.ok(preflight?.['access-control-allow-methods']?.includes('POST'));
  assert.ok(preflight?.['access-control-allow-headers']?.includes('Authorization'));
  assert.equal(preflight?.['access-control-max-age'], '86400');
  assert.equal(corsPreflightHeaders(EVIL, ALLOWLIST), null);
});

test('cors: socket checker allows listed origins and rejects the rest', async () => {
  const check = createSocketCorsChecker(ALLOWLIST);
  const run = (origin: string | undefined): Promise<boolean> =>
    new Promise((resolve, reject) => {
      check(origin, (err, allow) => (err ? reject(err) : resolve(allow ?? false)));
    });
  assert.equal(await run('http://localhost:3000'), true);
  assert.equal(await run(undefined), true);
  await assert.rejects(() => run(EVIL), /Origin not allowed/);
});

test('cors: REST — ACAO only for allowed origins, preflight answered', async (t) => {
  const { server, base } = await startTestServer(ALLOWLIST);
  t.after(() => server.close());

  const allowed = await rawRequest(base, '/health', { headers: { origin: 'http://localhost:3000' } });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers['access-control-allow-origin'], 'http://localhost:3000');
  assert.equal(allowed.headers['access-control-allow-credentials'], 'true');
  assert.equal(allowed.headers.vary, 'Origin');

  const evil = await rawRequest(base, '/health', { headers: { origin: EVIL } });
  assert.equal(evil.status, 200);
  assert.equal(evil.headers['access-control-allow-origin'], undefined);
  assert.equal(evil.headers['access-control-allow-credentials'], undefined);

  const noOrigin = await rawRequest(base, '/health');
  assert.equal(noOrigin.status, 200);
  assert.equal(noOrigin.headers['access-control-allow-origin'], undefined);

  const preflightOk = await rawRequest(base, '/api/tournaments', {
    method: 'OPTIONS',
    headers: {
      origin: 'https://poker.example.com',
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'authorization',
    },
  });
  assert.equal(preflightOk.status, 204);
  assert.equal(preflightOk.headers['access-control-allow-origin'], 'https://poker.example.com');
  assert.ok(preflightOk.headers['access-control-allow-methods']?.includes('POST'));
  assert.ok(preflightOk.headers['access-control-allow-headers']?.includes('Authorization'));

  const preflightEvil = await rawRequest(base, '/api/tournaments', {
    method: 'OPTIONS',
    headers: { origin: EVIL, 'access-control-request-method': 'POST' },
  });
  assert.equal(preflightEvil.status, 204);
  assert.equal(preflightEvil.headers['access-control-allow-origin'], undefined);
});

test('cors: WS — allowed origin connects, evil origin gets connect_error, no origin connects', async (t) => {
  const { server, base } = await startTestServer(ALLOWLIST);
  t.after(() => server.close());
  const token = await loginToken(base, 'admin@company.com');

  const allowed = connect(base, token, 'http://localhost:3000');
  t.after(() => allowed.close());
  await awaitConnect(allowed);

  const evil = connect(base, token, EVIL);
  t.after(() => evil.close());
  const err = await awaitConnectError(evil);
  assert.match(err.message, /xhr poll error|websocket error|Origin not allowed/i);

  const noOrigin = connect(base, token);
  t.after(() => noOrigin.close());
  await awaitConnect(noOrigin);
});

test('cors: default allowlist — localhost:3000 connects, evil origin refused', async (t) => {
  const { server, base } = await startTestServer();
  t.after(() => server.close());
  const token = await loginToken(base, 'admin@company.com');

  const allowed = connect(base, token, 'http://localhost:3000');
  t.after(() => allowed.close());
  await awaitConnect(allowed);

  const evil = connect(base, token, EVIL);
  t.after(() => evil.close());
  await awaitConnectError(evil);
});
