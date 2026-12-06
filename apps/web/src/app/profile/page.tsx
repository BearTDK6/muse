import { Suspense } from 'react';
import { connection } from 'next/server';
import ProfileView from '@/components/ProfileView';

/**
 * Profile (PRD §5.3) — WEB-02 replaced the WEB-01 placeholder with the
 * real view: `GET /api/users/me` for display, `PATCH /api/users/me`
 * (AUTH-02) for edits. Session-dependent, so it follows the shell
 * pattern from LB-02: `await connection()` inside `<Suspense>` marks
 * the route dynamic and the view streams in per request.
 */
async function ProfileShell() {
  await connection();
  return <ProfileView />;
}

export default function ProfilePage() {
  return (
    <Suspense fallback={<p className="text-sm text-text-muted">Loading your profile…</p>}>
      <ProfileShell />
    </Suspense>
  );
}
