import Link from "next/link";

/**
 * Dashboard (PRD §5.3 Screen 1): welcome, next tournament, my statistics,
 * recent tournaments, leaderboard preview, online members.
 * No backend yet (AUTH/TRN land later), so every section shows an honest
 * empty state instead of fake data.
 */
function Card({
  title,
  children,
}: Readonly<{ title: string; children: React.ReactNode }>) {
  return (
    <section className="rounded-lg border border-border bg-surface p-5">
      <h2 className="mb-3 text-base font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Empty({ text }: Readonly<{ text: string }>) {
  return <p className="text-sm text-text-muted">{text}</p>;
}

export default function DashboardPage() {
  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">
          Welcome back
        </h1>
        <p className="mt-1 text-sm text-text-muted">
          Your next tournament, stats and standings — all in one place.
        </p>
      </div>

      <div className="grid gap-6 md:grid-cols-2">
        <Card title="Next tournament">
          <Empty text="No tournament scheduled yet. When an admin creates one, it will show up here with registration." />
          <Link
            href="/tournaments"
            className="mt-4 inline-block rounded-md bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover"
          >
            View tournaments
          </Link>
        </Card>

        <Card title="My statistics">
          <dl className="grid grid-cols-3 gap-4 text-center">
            <div>
              <dt className="text-xs text-text-muted">Rank</dt>
              <dd className="tabular mt-1 text-xl font-semibold">—</dd>
            </div>
            <div>
              <dt className="text-xs text-text-muted">Points</dt>
              <dd className="tabular mt-1 text-xl font-semibold">—</dd>
            </div>
            <div>
              <dt className="text-xs text-text-muted">Tournaments</dt>
              <dd className="tabular mt-1 text-xl font-semibold">—</dd>
            </div>
          </dl>
          <p className="mt-3 text-sm text-text-muted">
            Play your first tournament to see stats here.
          </p>
        </Card>
      </div>

      <div className="grid gap-6 md:grid-cols-2">
        <Card title="Recent tournaments">
          <Empty text="No finished tournaments yet." />
        </Card>

        <Card title="Global leaderboard">
          <Empty text="No points awarded yet. The leaderboard fills up once tournaments finish." />
          <Link
            href="/leaderboard"
            className="mt-4 inline-block text-sm font-medium text-primary-hover hover:underline"
          >
            View full leaderboard →
          </Link>
        </Card>
      </div>

      <Card title="Online members">
        <Empty text="Nobody online right now." />
      </Card>
    </div>
  );
}
