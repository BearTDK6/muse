import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * AUTH-01 — JWT auth (PRD §Module 01, docs/api-contract.md).
 *
 * HS256 JWT signed with node:crypto only — the server keeps its zero
 * runtime-dependency policy (Prisma aside). Payload is minimal:
 * sub (user id), email, role, iat, exp.
 */

export interface JwtPayload {
  sub: string;
  email: string;
  role: string;
  iat: number;
  exp: number;
}

export interface AuthConfig {
  /** HMAC secret for HS256. Never commit a production value. */
  jwtSecret: string;
  /** Token lifetime in seconds (default 86400 = 24h). */
  jwtExpiresInSeconds: number;
  /** Whitelisted company emails, already lower-cased. An entry starting
   *  with `@` (e.g. `@company.example`) is a domain rule: it allows any
   *  email at that domain. */
  allowedEmails: Set<string>;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Parse `AUTH_ALLOWED_EMAILS` (comma-separated) into a lower-cased set.
 *  Entries starting with `@` are kept as-is: they are domain rules, see
 *  `isWhitelisted`. */
export function parseAllowedEmails(raw: string | undefined): Set<string> {
  if (!raw) return new Set();
  return new Set(
    raw
      .split(',')
      .map((e) => normalizeEmail(e))
      .filter((e) => e.length > 0),
  );
}

/**
 * AUTH-04 — an entry starting with `@` is a domain rule: it allows any
 * email at that domain (`@company.example` matches `a@company.example`
 * but not `a@notcompany.example`, because the `@` is part of the match).
 * Plain entries still require an exact match.
 */
export function isWhitelisted(email: string, allowedEmails: Set<string>): boolean {
  const normalized = normalizeEmail(email);
  if (allowedEmails.has(normalized)) return true;
  for (const entry of allowedEmails) {
    if (entry.startsWith('@') && normalized.endsWith(entry)) return true;
  }
  return false;
}

function base64urlEncode(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

export function signJwt(
  claims: Omit<JwtPayload, 'iat' | 'exp'>,
  secret: string,
  expiresInSeconds: number,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): string {
  const header = base64urlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64urlEncode(
    JSON.stringify({ ...claims, iat: nowSeconds, exp: nowSeconds + expiresInSeconds }),
  );
  const signature = createHmac('sha256', secret)
    .update(`${header}.${payload}`)
    .digest();
  return `${header}.${payload}.${base64urlEncode(signature)}`;
}

/** Returns the payload when the signature is valid and the token is unexpired, else null. */
export function verifyJwt(
  token: string,
  secret: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): JwtPayload | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, payload, signature] = parts;
  let expected: Buffer;
  let actual: Buffer;
  try {
    expected = createHmac('sha256', secret).update(`${header}.${payload}`).digest();
    actual = Buffer.from(signature, 'base64url');
  } catch {
    return null;
  }
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const p = parsed as Record<string, unknown>;
  if (
    typeof p['sub'] !== 'string' ||
    typeof p['email'] !== 'string' ||
    typeof p['role'] !== 'string' ||
    typeof p['iat'] !== 'number' ||
    typeof p['exp'] !== 'number'
  ) {
    return null;
  }
  if (p['exp'] <= nowSeconds) return null;
  return {
    sub: p['sub'],
    email: p['email'],
    role: p['role'],
    iat: p['iat'],
    exp: p['exp'],
  };
}

/** Extract the token from an `Authorization: Bearer <token>` header, else null. */
export function bearerToken(authorization: string | undefined): string | null {
  if (!authorization) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
  return match ? match[1]!.trim() : null;
}
