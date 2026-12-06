import { Suspense } from 'react';
import { connection } from 'next/server';
import TournamentList from '@/components/TournamentList';

/**
 * Tournament list (PRD §5.3 Screen 2) — WEB-02 wired it to the real
 * API. Session-dependent like the dashboard, so it follows the same
 * shell pattern: `await connection()` inside a `<Suspense>` boundary
 * marks the route dynamic and the list streams in per request. Open a
 * tournament to reach its waiting room (TRN-03), where registration
 * happens.
 */
async function TournamentListShell() {
  await connection();
  return <TournamentList />;
}

export default function TournamentsPage() {
  return (
    <Suspense fallback={<p className="text-sm text-text-muted">Loading the tournaments…</p>}>
      <TournamentListShell />
    </Suspense>
  );
}
