import { Suspense } from 'react';
import { connection } from 'next/server';
import DashboardHome from '@/components/DashboardHome';

/**
 * Dashboard (PRD §5.3 Screen 1) — WEB-02 wired it to the real API.
 *
 * The dashboard is session-dependent (sign-in form when signed out,
 * personal data when signed in), so the route cannot prerender
 * statically: `await connection()` marks it dynamic from inside the
 * `<Suspense>` boundary, the pattern LB-02 established — the shell
 * streams instantly and the dashboard fills in per request.
 */
async function DashboardShell() {
  await connection();
  return <DashboardHome />;
}

export default function DashboardPage() {
  return (
    <Suspense fallback={<p className="text-sm text-text-muted">Loading the dashboard…</p>}>
      <DashboardShell />
    </Suspense>
  );
}
