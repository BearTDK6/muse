import { Suspense } from 'react';
import BlackjackLobby from '@/components/BlackjackLobby';

/**
 * XB-05 — blackjack lobby (docs/api-contract.md §1.11).
 *
 * The lobby is session-gated like the dashboard, so the route cannot
 * prerender statically: the client component reads the JWT from
 * `localStorage` behind a `<Suspense>` boundary, the pattern the
 * game room established.
 */
export default function BlackjackPage() {
  return (
    <Suspense fallback={<p className="text-sm text-text-muted">Loading the blackjack tables…</p>}>
      <BlackjackLobby />
    </Suspense>
  );
}
