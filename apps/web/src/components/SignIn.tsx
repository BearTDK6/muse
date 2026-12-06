'use client';

import { useState } from 'react';
import { isValidEmail, loginErrorMessage, TOKEN_KEY } from '../lib/session';

/**
 * WEB-02 — sign-in form (PRD §5.3, docs/api-contract.md §1.1).
 *
 * Company-email whitelist sign-in: `POST /api/auth/login` with the
 * email (and an optional name the first time) returns a JWT, stored in
 * `localStorage` under `cpc_token` — the token every other component
 * (waiting room, poker table, leaderboard, admin) already reads. After
 * a successful sign-in the page reloads so the whole app picks the
 * session up. Server error codes are mapped to friendly copy by
 * `loginErrorMessage`; nothing is faked when sign-in fails.
 */

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';

type SignInState =
  | { phase: 'idle' }
  | { phase: 'submitting' }
  | { phase: 'error'; message: string };

async function requestLogin(
  email: string,
  fullName: string,
): Promise<{ ok: true; token: string } | { ok: false; message: string }> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email,
        ...(fullName.trim() ? { fullName: fullName.trim() } : {}),
      }),
    });
  } catch {
    return { ok: false, message: 'Could not reach the server. Please try again.' };
  }
  const body = (await res.json().catch(() => null)) as
    | { token?: string; error?: string }
    | null;
  if (res.ok && typeof body?.token === 'string') {
    return { ok: true, token: body.token };
  }
  return { ok: false, message: loginErrorMessage(body?.error) };
}

export default function SignIn() {
  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [state, setState] = useState<SignInState>({ phase: 'idle' });

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (state.phase === 'submitting') return;
    if (!isValidEmail(email)) {
      setState({ phase: 'error', message: loginErrorMessage('validation_error') });
      return;
    }
    setState({ phase: 'submitting' });
    void requestLogin(email, fullName).then((result) => {
      if (result.ok) {
        window.localStorage.setItem(TOKEN_KEY, result.token);
        window.location.reload();
        return;
      }
      setState({ phase: 'error', message: result.message });
    });
  };

  return (
    <section className="mx-auto w-full max-w-md rounded-lg border border-border bg-surface p-6">
      <h2 className="text-base font-semibold">Sign in to play</h2>
      <p className="mt-1 text-sm text-text-muted">
        Use your company email. If it is on the whitelist you are signed in
        right away — no password needed.
      </p>
      <form onSubmit={submit} className="mt-4 flex flex-col gap-3">
        <label className="flex flex-col gap-1 text-sm text-text-muted">
          Company email
          <input
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="you@company.com"
            className="rounded-md border border-border bg-surface-raised px-3 py-2 text-sm text-text"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm text-text-muted">
          Your name <span className="text-xs">(first sign-in only)</span>
          <input
            type="text"
            autoComplete="name"
            value={fullName}
            onChange={(event) => setFullName(event.target.value)}
            placeholder="Jane Cooper"
            className="rounded-md border border-border bg-surface-raised px-3 py-2 text-sm text-text"
          />
        </label>
        {state.phase === 'error' && (
          <p role="alert" className="text-sm text-red-400">
            {state.message}
          </p>
        )}
        <button
          type="submit"
          disabled={state.phase === 'submitting'}
          className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover disabled:opacity-60"
        >
          {state.phase === 'submitting' ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </section>
  );
}
