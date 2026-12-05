import { Suspense } from 'react';
import WaitingRoom from '@/components/WaitingRoom';

/**
 * TRN-03 — tournament waiting room (PRD §5.3 Screen 3).
 *
 * With `cacheComponents` enabled, `params` is runtime data: the page
 * itself must not await it during prerendering, so the read lives in
 * a child Server Component behind a `<Suspense>` boundary — the static
 * shell ships instantly and the room streams in (see
 * `messages/blocking-prerender-dynamic.md` in the installed Next.js
 * docs). The client component then fetches the waiting-room data
 * from the API.
 */
async function WaitingRoomLoader({
  params,
}: Readonly<{ params: Promise<{ id: string }> }>) {
  const { id } = await params;
  return <WaitingRoom tournamentId={id} />;
}

export default function TournamentWaitingRoomPage({
  params,
}: Readonly<{ params: Promise<{ id: string }> }>) {
  return (
    <Suspense fallback={<p className="text-sm text-text-muted">Loading the waiting room…</p>}>
      <WaitingRoomLoader params={params} />
    </Suspense>
  );
}
