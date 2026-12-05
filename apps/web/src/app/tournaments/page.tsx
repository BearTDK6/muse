export default function TournamentsPage() {
  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-4">
      <h1 className="text-2xl font-semibold tracking-tight">Tournaments</h1>
      <p className="text-sm text-text-muted">
        The tournament list is not wired to the API yet. To see a
        tournament&rsquo;s waiting room — participants, ready state and the
        server-time countdown — open{' '}
        <code className="text-text">/tournaments/&lt;tournament-id&gt;</code>{' '}
        (TRN-03) once you have signed in through the API.
      </p>
    </div>
  );
}
