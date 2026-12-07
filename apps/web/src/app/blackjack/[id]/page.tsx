import { Suspense } from 'react';
import BlackjackTable from '@/components/BlackjackTable';

/**
 * XB-05 — one blackjack table (docs/api-contract.md §1.11 + §2 XB-04).
 *
 * With `cacheComponents` enabled, `params` is runtime data: the page
 * itself must not await it during prerendering, so the read lives in
 * a child Server Component behind a `<Suspense>` boundary — the static
 * shell ships instantly and the table streams in (see the
 * tournaments/[id] page for the same pattern).
 */
async function BlackjackTableLoader({
  params,
}: Readonly<{ params: Promise<{ id: string }> }>) {
  const { id } = await params;
  return <BlackjackTable tableId={id} />;
}

export default function BlackjackTablePage({
  params,
}: Readonly<{ params: Promise<{ id: string }> }>) {
  return (
    <Suspense fallback={<p className="text-sm text-text-muted">Loading the table…</p>}>
      <BlackjackTableLoader params={params} />
    </Suspense>
  );
}
