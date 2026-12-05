/**
 * Production hardening (follow-up QA-03, issue #59).
 *
 * The server signs JWTs with `JWT_SECRET`. Before this module the
 * entrypoint fell back to a public dev default (`'dev-only-secret-change-me'`)
 * with only a console warning whenever the env var was unset — so a
 * production deploy that forgot the secret would sign every token with a
 * secret printed in the public source, and anyone could forge an admin
 * token. Now the server fails fast instead: in production
 * (`NODE_ENV=production`) a missing, blank, or dev-default secret is a
 * startup error, not a warning. Dev keeps the insecure default so the
 * local stack still starts with zero config.
 *
 * TLS is out of scope for code — the server only ever listens plain HTTP
 * (see `docs/deployment.md`): production must run behind TLS termination
 * (reverse proxy / load balancer).
 */

/** Insecure fallback secret, dev only. Never use in production. */
export const DEV_JWT_SECRET = 'dev-only-secret-change-me';

/**
 * Resolve the JWT signing secret from the environment.
 *
 * - `NODE_ENV=production` + missing/blank `JWT_SECRET` → throws.
 * - `NODE_ENV=production` + the dev default as `JWT_SECRET` → throws
 *   (setting the public default explicitly is the same misconfiguration).
 * - Anything else → the trimmed `JWT_SECRET` when set, else the dev
 *   default. The caller warns when the default is in use.
 */
export function resolveJwtSecret(env: {
  NODE_ENV?: string;
  JWT_SECRET?: string;
}): string {
  const secret = env.JWT_SECRET?.trim() || undefined;
  if (env.NODE_ENV === 'production') {
    if (!secret) {
      throw new Error(
        '[auth] Refusing to start: NODE_ENV=production requires JWT_SECRET to be set. ' +
          'Set it from your secret manager / host env (see docs/deployment.md) — ' +
          'never commit a real secret to the repo.',
      );
    }
    if (secret === DEV_JWT_SECRET) {
      throw new Error(
        '[auth] Refusing to start: JWT_SECRET must not be the public dev default in production. ' +
          'Set a long random secret from your secret manager / host env (see docs/deployment.md).',
      );
    }
    return secret;
  }
  return secret ?? DEV_JWT_SECRET;
}
