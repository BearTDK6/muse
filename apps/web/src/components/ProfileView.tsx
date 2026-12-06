'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { TOKEN_KEY, type CurrentUser } from '../lib/session';

/**
 * WEB-02 — profile view (PRD §5.3, docs/api-contract.md §1.2).
 *
 * Shows the signed-in user from `GET /api/users/me` and edits the
 * fields AUTH-02 allows (`fullName`, `nickname`, `department`) through
 * `PATCH /api/users/me`. Email and role are server-owned and shown
 * read-only. Signed out, the page points back to the dashboard sign-in.
 */

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';

type ProfileResult =
  | { status: 'ok'; me: CurrentUser }
  | { status: 'unauthorized' }
  | { status: 'error'; message: string };

async function fetchMe(token: string): Promise<ProfileResult> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}/api/users/me`, {
      headers: { authorization: `Bearer ${token}` },
    });
  } catch {
    return { status: 'error', message: 'Could not reach the server. Please reload.' };
  }
  if (res.status === 401) return { status: 'unauthorized' };
  if (!res.ok) return { status: 'error', message: 'Something went wrong loading your profile.' };
  return { status: 'ok', me: (await res.json()) as CurrentUser };
}

type ViewState =
  | { phase: 'loading' }
  | { phase: 'signedOut' }
  | { phase: 'error'; message: string }
  | { phase: 'ready'; me: CurrentUser };

export default function ProfileView() {
  const [state, setState] = useState<ViewState>({ phase: 'loading' });
  const [fullName, setFullName] = useState('');
  const [nickname, setNickname] = useState('');
  const [department, setDepartment] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveNote, setSaveNote] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    const token = window.localStorage.getItem(TOKEN_KEY);
    if (token === null) {
      void Promise.resolve().then(() => setState({ phase: 'signedOut' }));
      return;
    }
    void fetchMe(token).then((result) => {
      if (result.status === 'unauthorized') {
        window.localStorage.removeItem(TOKEN_KEY);
        setState({ phase: 'signedOut' });
        return;
      }
      if (result.status === 'error') {
        setState({ phase: 'error', message: result.message });
        return;
      }
      setFullName(result.me.fullName);
      setNickname(result.me.nickname ?? '');
      setDepartment(result.me.department ?? '');
      setState({ phase: 'ready', me: result.me });
    });
  }, []);

  const signOut = () => {
    window.localStorage.removeItem(TOKEN_KEY);
    window.location.reload();
  };

  const save = (event: React.FormEvent) => {
    event.preventDefault();
    const token = window.localStorage.getItem(TOKEN_KEY);
    if (token === null || saving || state.phase !== 'ready') return;
    if (fullName.trim() === '') {
      setSaveError('Your name cannot be empty.');
      return;
    }
    setSaving(true);
    setSaveNote(null);
    setSaveError(null);
    void (async () => {
      try {
        const res = await fetch(`${API_URL}/api/users/me`, {
          method: 'PATCH',
          headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            fullName: fullName.trim(),
            nickname: nickname.trim() === '' ? null : nickname.trim(),
            department: department.trim() === '' ? null : department.trim(),
          }),
        });
        if (!res.ok) {
          setSaveError('Could not save your profile. Check the fields and try again.');
          return;
        }
        const me = (await res.json()) as CurrentUser;
        setState({ phase: 'ready', me });
        setSaveNote('Profile saved.');
      } catch {
        setSaveError('Could not reach the server. Please try again.');
      } finally {
        setSaving(false);
      }
    })();
  };

  if (state.phase === 'loading') {
    return <p className="text-sm text-text-muted">Loading…</p>;
  }
  if (state.phase === 'signedOut') {
    return (
      <div className="mx-auto flex max-w-5xl flex-col gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">Profile</h1>
        <p className="text-sm text-text-muted">
          Sign in to see and edit your profile.{' '}
          <Link href="/" className="font-medium text-primary-hover hover:underline">
            Go to sign-in →
          </Link>
        </p>
      </div>
    );
  }
  if (state.phase === 'error') {
    return (
      <div className="mx-auto flex max-w-5xl flex-col gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">Profile</h1>
        <p role="alert" className="text-sm text-red-400">
          {state.message}
        </p>
      </div>
    );
  }

  const { me } = state;

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-6">
      <div className="flex items-start justify-between gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">Profile</h1>
        <button
          type="button"
          onClick={signOut}
          className="rounded-md border border-border bg-surface-raised px-3 py-1.5 text-sm font-medium transition-colors hover:bg-surface"
        >
          Sign out
        </button>
      </div>

      <section className="rounded-lg border border-border bg-surface p-5">
        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs text-text-muted">Email</dt>
            <dd className="mt-0.5">{me.email}</dd>
          </div>
          <div>
            <dt className="text-xs text-text-muted">Role</dt>
            <dd className="mt-0.5">{me.role === 'ADMIN' ? 'Admin' : 'Player'}</dd>
          </div>
        </dl>
      </section>

      <section className="rounded-lg border border-border bg-surface p-5">
        <h2 className="mb-3 text-base font-semibold">Edit profile</h2>
        <form onSubmit={save} className="flex max-w-md flex-col gap-3">
          <label className="flex flex-col gap-1 text-sm text-text-muted">
            Full name
            <input
              type="text"
              value={fullName}
              onChange={(event) => setFullName(event.target.value)}
              maxLength={100}
              className="rounded-md border border-border bg-surface-raised px-3 py-2 text-sm text-text"
            />
          </label>
          <label className="flex flex-col gap-1 text-sm text-text-muted">
            Nickname
            <input
              type="text"
              value={nickname}
              onChange={(event) => setNickname(event.target.value)}
              maxLength={30}
              placeholder="Shown at the table"
              className="rounded-md border border-border bg-surface-raised px-3 py-2 text-sm text-text"
            />
          </label>
          <label className="flex flex-col gap-1 text-sm text-text-muted">
            Department
            <input
              type="text"
              value={department}
              onChange={(event) => setDepartment(event.target.value)}
              maxLength={100}
              placeholder="Engineering"
              className="rounded-md border border-border bg-surface-raised px-3 py-2 text-sm text-text"
            />
          </label>
          {saveError && (
            <p role="alert" className="text-sm text-red-400">
              {saveError}
            </p>
          )}
          {saveNote && <p className="text-sm text-text-muted">{saveNote}</p>}
          <button
            type="submit"
            disabled={saving}
            className="self-start rounded-md bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover disabled:opacity-60"
          >
            {saving ? 'Saving…' : 'Save changes'}
          </button>
        </form>
      </section>
    </div>
  );
}
