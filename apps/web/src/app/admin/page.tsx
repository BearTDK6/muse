import { Suspense } from 'react';
import { connection } from 'next/server';
import AdminDashboard from '@/components/AdminDashboard';

/**
 * ADMIN-01 — admin dashboard page (PRD §5.3).
 *
 * The dashboard is token-gated, so the route cannot prerender
 * statically: `await connection()` (the `cacheComponents` replacement
 * for `force-dynamic`, which this project's `next.config.ts` forbids)
 * marks it dynamic. The call lives inside the `<Suspense>` boundary —
 * outside it, the build rejects the route for accessing runtime data
 * during prerender — so the shell streams instantly and the dashboard
 * fills in per request, like the leaderboard and the game room.
 */
async function AdminShell() {
  await connection();
  return <AdminDashboard />;
}

export default function AdminPage() {
  return (
    <Suspense fallback={<p className="text-sm text-text-muted">Loading the admin dashboard…</p>}>
      <AdminShell />
    </Suspense>
  );
}
