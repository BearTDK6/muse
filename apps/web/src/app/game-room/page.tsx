import { Suspense } from 'react';
import GameRoomLoader from '@/components/GameRoomLoader';

/**
 * WS-04 — poker table UI (PRD §5.3 Screen 4).
 *
 * `useSearchParams` is runtime data, so the read lives in the client
 * component behind a `<Suspense>` boundary — the static shell ships
 * instantly and the room streams in (see the tournaments/[id] page for
 * the same pattern).
 */
export default function GameRoomPage() {
  return (
    <Suspense fallback={<p className="text-sm text-text-muted">Loading the game room…</p>}>
      <GameRoomLoader />
    </Suspense>
  );
}
