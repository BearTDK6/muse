import { Suspense } from 'react';
import { connection } from 'next/server';
import TetGame from '@/components/TetGame';

/**
 * TET-01 — "Vua Tiếng Việt – Đại Chiến Tết 2027" tab (issue #79).
 *
 * The tab is session-gated like the dashboard, so the route cannot
 * prerender statically: `await connection()` marks it dynamic from
 * inside the `<Suspense>` boundary, the pattern LB-02 established.
 * The game itself is fully client-side (no backend, no new deploy);
 * the engine, questions, stage and host panel land in TET-02..TET-05.
 */
async function TetShell() {
  await connection();
  return <TetGame />;
}

export default function TetPage() {
  return (
    <Suspense fallback={<p className="text-sm text-text-muted">Loading Tết 2027…</p>}>
      <TetShell />
    </Suspense>
  );
}
