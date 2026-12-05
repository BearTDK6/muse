import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { bearerToken, isWhitelisted, signJwt, verifyJwt, type AuthConfig } from './auth.ts';
import {
  deriveFullName,
  toPublicProfile,
  toPublicUser,
  type ProfilePatch,
  type UserRecord,
  type UserStore,
} from './users.ts';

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
const MAX_FULL_NAME_LENGTH = 100;
const MAX_NICKNAME_LENGTH = 30;
const MAX_DEPARTMENT_LENGTH = 100;
const MAX_AVATAR_URL_LENGTH = 2048;

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

type PatchValidation = { ok: true; patch: ProfilePatch } | { ok: false; message: string };

/**
 * AUTH-02 — validate a profile patch. Only `fullName`, `nickname`,
 * `avatarUrl` and `department` are updatable; `email`, `role`, `status`,
 * `id` and `createdAt` in the body are ignored (email is immutable).
 * `null` clears an optional field; `undefined` (absent key) leaves it.
 */
function validateProfilePatch(body: Record<string, unknown>): PatchValidation {
  const patch: ProfilePatch = {};
  let hasField = false;
  if ('fullName' in body) {
    hasField = true;
    const value = body['fullName'];
    if (
      typeof value !== 'string' ||
      value.trim().length === 0 ||
      value.trim().length > MAX_FULL_NAME_LENGTH
    ) {
      return { ok: false, message: 'fullName must be a non-empty string of at most 100 characters' };
    }
    patch.fullName = value.trim();
  }
  if ('nickname' in body) {
    hasField = true;
    const value = body['nickname'];
    if (value === null) {
      patch.nickname = null;
    } else if (
      typeof value === 'string' &&
      value.trim().length >= 1 &&
      value.trim().length <= MAX_NICKNAME_LENGTH
    ) {
      patch.nickname = value.trim();
    } else {
      return { ok: false, message: 'nickname must be null or a string of 1-30 characters' };
    }
  }
  if ('avatarUrl' in body) {
    hasField = true;
    const value = body['avatarUrl'];
    if (value === null) {
      patch.avatarUrl = null;
    } else if (
      typeof value === 'string' &&
      value.trim().length >= 1 &&
      value.trim().length <= MAX_AVATAR_URL_LENGTH &&
      isHttpUrl(value.trim())
    ) {
      patch.avatarUrl = value.trim();
    } else {
      return { ok: false, message: 'avatarUrl must be null or a valid http(s) URL of at most 2048 characters' };
    }
  }
  if ('department' in body) {
    hasField = true;
    const value = body['department'];
    if (value === null) {
      patch.department = null;
    } else if (
      typeof value === 'string' &&
      value.trim().length >= 1 &&
      value.trim().length <= MAX_DEPARTMENT_LENGTH
    ) {
      patch.department = value.trim();
    } else {
      return { ok: false, message: 'department must be null or a string of 1-100 characters' };
    }
  }
  if (!hasField) {
    return {
      ok: false,
      message: 'At least one updatable field is required: fullName, nickname, avatarUrl, department',
    };
  }
  return { ok: true, patch };
}

/** Resolve the Bearer JWT to the calling user, or `null` when unauthenticated. */
async function authenticate(
  req: IncomingMessage,
  users: UserStore,
  jwtSecret: string,
): Promise<UserRecord | null> {
  const token = bearerToken(req.headers.authorization);
  const payload = token ? verifyJwt(token, jwtSecret) : null;
  if (!payload) return null;
  return users.findById(payload.sub);
}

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
        const user = await authenticate(req, users, auth.jwtSecret);
        if (!user) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        sendJson(res, 200, toPublicUser(user));
        return;
      }

      // PATCH /api/users/me — AUTH-02: update the caller's own profile.
      // Email is immutable: an `email` field in the body is ignored.
      if (req.method === 'PATCH' && url.pathname === '/api/users/me') {
        const user = await authenticate(req, users, auth.jwtSecret);
        if (!user) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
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
        const validated = validateProfilePatch(body);
        if (!validated.ok) {
          sendJson(res, 400, { error: 'validation_error', message: validated.message });
          return;
        }
        const updated = await users.updateProfile(user.id, validated.patch);
        if (!updated) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        sendJson(res, 200, toPublicUser(updated));
        return;
      }

      // GET /api/users/:id — AUTH-02: public profile of another player
      // (no email, no account status). Any authenticated user may read it.
      const userIdMatch = req.method === 'GET' ? /^\/api\/users\/([^/]+)$/.exec(url.pathname) : null;
      if (userIdMatch) {
        const caller = await authenticate(req, users, auth.jwtSecret);
        if (!caller) {
          sendJson(res, 401, { error: 'unauthorized', message: 'A valid Bearer token is required' });
          return;
        }
        const target = await users.findById(userIdMatch[1]!);
        if (!target) {
          sendJson(res, 404, { error: 'not_found', message: 'User not found' });
          return;
        }
        sendJson(res, 200, toPublicProfile(target));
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
