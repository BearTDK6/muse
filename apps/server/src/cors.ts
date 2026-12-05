/**
 * CORS allowlist (follow-up QA-03, issue #58).
 *
 * Before this module the Socket.IO gateway ran `cors: { origin: true }`
 * — any website could open a WebSocket to the server with
 * `credentials: true` — and the REST API set no CORS policy at all.
 * The JWT was the only boundary, so a stolen/leaked token could be
 * used from any malicious page to read game state, chat history and
 * hole cards.
 *
 * Now both surfaces share one allowlist, configured through the
 * `CORS_ALLOWED_ORIGINS` env var (comma-separated origins, e.g.
 * `https://poker.company.example,https://play.company.example`):
 * - a request whose `Origin` is on the list gets
 *   `Access-Control-Allow-Origin` (echoed) + credentials;
 * - a request from any other origin gets no CORS headers, so the
 *   browser blocks the response / the Socket.IO handshake is refused;
 * - a request with *no* `Origin` header is not a browser cross-origin
 *   request at all (curl, native clients, server-to-server, and the
 *   Node test clients) and is allowed through — CORS only ever
 *   constrains browsers.
 *
 * The dev default is the local web app (`http://localhost:3000` and
 * `http://127.0.0.1:3000`): the web client runs on :3000 while the
 * API runs on :3001, so same-machine dev is cross-origin by design.
 * Production must set `CORS_ALLOWED_ORIGINS` to the real web domain(s);
 * the dev default is only a fallback when the env var is unset/empty.
 */

export const DEFAULT_ALLOWED_ORIGINS: readonly string[] = [
  'http://localhost:3000',
  'http://127.0.0.1:3000',
];

/**
 * Normalize one origin for comparison: lowercase scheme + host, drop a
 * trailing slash, keep an explicit port. Returns `null` when the value
 * is not a bare http(s) origin (wrong scheme, a path/query/fragment,
 * userinfo, or unparseable) — such entries are dropped, never matched.
 */
export function normalizeOrigin(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username !== '' || url.password !== '') return null;
  if (url.pathname !== '/' && url.pathname !== '') return null;
  if (url.search !== '' || url.hash !== '') return null;
  return url.origin.toLowerCase();
}

/**
 * Parse the `CORS_ALLOWED_ORIGINS` env value (comma-separated) into a
 * deduped list of normalized origins. Invalid entries are dropped
 * silently — a typo in one origin must not break the whole list.
 */
export function parseAllowedOrigins(value: string | undefined): string[] {
  if (value === undefined) return [];
  const seen = new Set<string>();
  for (const raw of value.split(',')) {
    const normalized = normalizeOrigin(raw);
    if (normalized !== null) seen.add(normalized);
  }
  return [...seen];
}

/**
 * Resolve the effective allowlist: the env var when it parses to at
 * least one valid origin, otherwise the dev default. An env var that
 * only contains junk falls back to the default rather than locking
 * every browser out (and the startup log shows what was resolved).
 */
export function resolveAllowedOrigins(envValue: string | undefined): string[] {
  const parsed = parseAllowedOrigins(envValue);
  return parsed.length > 0 ? parsed : [...DEFAULT_ALLOWED_ORIGINS];
}

/**
 * Is this request origin allowed? `undefined`/empty means the request
 * carries no `Origin` header — not a browser cross-origin request —
 * so it is allowed through; CORS only constrains browsers.
 */
export function isOriginAllowed(
  origin: string | undefined,
  allowedOrigins: readonly string[],
): boolean {
  if (origin === undefined || origin.trim() === '') return true;
  const normalized = normalizeOrigin(origin);
  if (normalized === null) return false;
  return allowedOrigins.includes(normalized);
}

/**
 * Socket.IO `cors.origin` callback form: `(origin, callback) => void`.
 * A rejected origin makes the handshake fail and the client sees
 * `connect_error`.
 */
export function createSocketCorsChecker(
  allowedOrigins: readonly string[],
): (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => void {
  return (origin, callback) => {
    if (isOriginAllowed(origin, allowedOrigins)) {
      callback(null, true);
      return;
    }
    callback(new Error(`Origin not allowed: ${origin ?? '(none)'}`));
  };
}

/** CORS response headers for a REST request from an allowed origin. */
export function corsHeadersForOrigin(
  origin: string | undefined,
  allowedOrigins: readonly string[],
): Record<string, string> | null {
  if (origin === undefined || origin.trim() === '') return null;
  const normalized = normalizeOrigin(origin);
  if (normalized === null || !allowedOrigins.includes(normalized)) return null;
  return {
    // Echo the request origin (never `*`: credentials are allowed, and
    // a reflected `*` with credentials is rejected by browsers anyway).
    'access-control-allow-origin': normalized,
    'access-control-allow-credentials': 'true',
    vary: 'Origin',
  };
}

/** Preflight (`OPTIONS`) response headers for an allowed origin. */
export function corsPreflightHeaders(
  origin: string | undefined,
  allowedOrigins: readonly string[],
): Record<string, string> | null {
  const headers = corsHeadersForOrigin(origin, allowedOrigins);
  if (headers === null) return null;
  return {
    ...headers,
    'access-control-allow-methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'access-control-allow-headers': 'Content-Type, Authorization',
    'access-control-max-age': '86400',
  };
}
