import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { SermonStatusBadge, SystemStatus } from "../components/status";
import { formatDuration, formatPreachedOn } from "../lib/format";
import { getOverview, overviewQuery } from "../lib/overview";

export const Route = createFileRoute("/")({
  loader: () => getOverview(),
  component: SermonsPage,
});

function SermonsPage() {
  const initial = Route.useLoaderData();
  const { data } = useQuery({ ...overviewQuery, initialData: initial });
  const { health, sermons, error } = data;

  return (
    <div className="mx-auto max-w-5xl px-4 py-6 sm:px-8 sm:py-8">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Sermons</h1>
          <p className="mt-0.5 text-sm text-muted">Upload a sermon, then publish to YouTube, your podcast and Reels.</p>
        </div>
        <SystemStatus health={health} error={error} />
      </header>

      <section aria-label="Sermon list" className="overflow-hidden rounded-xl border border-line bg-white">
        {sermons.length === 0 ? (
          <EmptyState reachable={Boolean(health?.db.ok)} />
        ) : (
          <table className="w-full text-left text-sm">
            <thead className="border-b border-line text-xs text-muted">
              <tr>
                <th className="px-4 py-2.5 font-medium">Title</th>
                <th className="hidden px-4 py-2.5 font-medium sm:table-cell">Preacher</th>
                <th className="px-4 py-2.5 font-medium">Preached</th>
                <th className="hidden px-4 py-2.5 text-right font-medium sm:table-cell">Length</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {sermons.map((s) => (
                <tr key={s.id} data-testid="sermon-row">
                  <td className="px-4 py-3 font-medium">{s.title}</td>
                  <td className="hidden px-4 py-3 text-muted sm:table-cell">{s.preacher ?? "—"}</td>
                  <td className="px-4 py-3 whitespace-nowrap text-muted tabular-nums">{formatPreachedOn(s.preachedOn)}</td>
                  <td className="hidden px-4 py-3 text-right text-muted tabular-nums sm:table-cell">{formatDuration(s.durationSeconds)}</td>
                  <td className="px-4 py-3">
                    <SermonStatusBadge status={s.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}

function EmptyState({ reachable }: { reachable: boolean }) {
  return (
    <div className="px-6 py-14 text-center">
      <p className="font-medium">{reachable ? "No sermons yet" : "Can't load sermons"}</p>
      <p className="mt-1 text-sm text-muted">
        {reachable ? (
          <>
            Seed demo data with <code className="rounded bg-canvas px-1">bun run db:seed</code>.
          </>
        ) : (
          <>
            Start the database and API: <code className="rounded bg-canvas px-1">bun run db:up && bun run dev</code>.
          </>
        )}
      </p>
    </div>
  );
}
