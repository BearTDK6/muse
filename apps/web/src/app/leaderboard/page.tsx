import { Suspense } from 'react';
import { connection } from 'next/server';
import LeaderboardBoard from '@/components/LeaderboardBoard';

/**
 * LB-02 — leaderboard page (PRD §5.3 Screen 5).
 *
 * The board is token-gated and the monthly tab defaults to the current
 * month, so the route cannot prerender statically: `await connection()`
 * (the `cacheComponents` replacement for `force-dynamic`, which this
 * project's `next.config.ts` forbids) marks it dynamic. The call lives
 * inside the `<Suspense>` boundary — outside it, the build rejects the
 * route for accessing runtime data during prerender — so the shell
 * streams instantly and the board fills in per request, like the game
 * room. That also keeps `new Date()` in the board (current-month
 * default) out of the static prerender, where it is blocked.
 */
async function LeaderboardShell() {
  await connection();
  return <LeaderboardBoard />;
}

export default function LeaderboardPage() {
  return (
    <Suspense fallback={<p className="text-sm text-text-muted">Loading the leaderboard…</p>}>
      <LeaderboardShell />
    </Suspense>
  );
}
