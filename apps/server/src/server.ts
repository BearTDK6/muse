import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { bearerToken, isWhitelisted, signJwt, verifyJwt, type AuthConfig } from './auth.ts';
import { deriveFullName, toPublicUser, type UserStore } from './users.ts';

/**
 * AUTH-01 — HTTP surface (PRD §Module 01, docs/api-contract.md).
 *
 * `createAppServer` is a factory so tests can run the real HTTP stack
 * against an in-memory user store; `index.ts` wires the Prisma store.
 * Error shape follows the API contract: `{ "error": "<code>", "message": "..." }`.
 */

export interface AppConfig {
  auth: AuthConfig;
  users: UserStore;
}

const MAX_JSON_BODY_BYTES = 64 * 1024;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > MAX_JSON_BODY_BYTES) {
      throw Object.assign(new Error('request body too large'), { status: 413 });
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (text.trim().length === 0) return {};
  return JSON.parse(text);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function createAppServer(config: AppConfig): Server {
  const { auth, users } = config;

  return createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

      if (req.method === 'GET' && url.pathname === '/health') {
        sendJson(res, 200, { status: 'ok', service: 'company-poker-club', version: '0.1.0' });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/') {
        sendJson(res, 200, {
          service: 'company-poker-club',
          docs: 'See docs/api-contract.md for the full API surface.',
        });
        return;
      }

      // POST /api/auth/login — company-email whitelist login, issues a JWT.
      if (req.method === 'POST' && url.pathname === '/api/auth/login') {
        let body: unknown;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          const status = (err as { status?: number }).status ?? 400;
          sendJson(res, status, {
            error: 'invalid_json',
            message: status === 413 ? 'Request body too large' : 'Request body must be valid JSON',
          });
          return;
        }
        if (!isRecord(body)) {
          sendJson(res, 400, { error: 'validation_error', message: 'Request body must be a JSON object' });
          return;
        }
        const email = typeof body['email'] === 'string' ? body['email'].trim() : '';
        const fullName = typeof body['fullName'] === 'string' ? body['fullName'] : undefined;
        if (!EMAIL_RE.test(email)) {
          sendJson(res, 400, { error: 'validation_error', message: 'A valid email is required' });
          return;
        }
        if (!isWhitelisted(email, auth.allowedEmails)) {
          sendJson(res, 403, {
            error: 'not_whitelisted',
            message: 'This email is not whitelisted for Company Poker Club',
          });
          return;
        }
        let user = await users.findByEmail(email);
        if (!user) {
          user = await users.create({ email, fullName: deriveFullName(email, fullName) });
        }
        if (user.status === 'DISABLED') {
          sendJson(res, 403, { error: 'account_disabled', message: 'This account is disabled' });
          return;
        }
        const token = signJwt(
          { sub: user.id, email: user.email, role: user.role },
          auth.jwtSecret,
          auth.jwtExpiresInSeconds,
        );
        sendJson(res, 200, { token, user: toPublicUser(user) });
        return;
      }

      // GET /api/users/me — requires a valid Bearer JWT.
      if (req.method === 'GET' && url.pathname === '/api/users/me') {
        const token = bearerToken(req.headers.authorization);
        const payload = token ? verifyJwt(token, auth.jwtSecret) : null;
        if (!payload) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        const user = await users.findById(payload.sub);
        if (!user) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        sendJson(res, 200, toPublicUser(user));
        return;
      }

      sendJson(res, 404, { error: 'not_found', path: url.pathname });
    })().catch((err: unknown) => {
      console.error('Unhandled request error:', err);
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'internal_error', message: 'Internal server error' });
      }
    });
  });
}
