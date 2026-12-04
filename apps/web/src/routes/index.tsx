import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { SermonStatusBadge, SystemStatus } from "../components/status";
import { fetchOverview, overviewQuery } from "../lib/api";
import { formatDuration, formatPreachedOn, missingClipsNote } from "../lib/format";

export const Route = createFileRoute("/")({
  validateSearch: (search: Record<string, unknown>): { uploaded?: string } =>
    typeof search.uploaded === "string" ? { uploaded: search.uploaded } : {},
  loader: () => fetchOverview(),
  component: SermonsPage,
});

function SermonsPage() {
  const initial = Route.useLoaderData();
  const { data } = useQuery({ ...overviewQuery, initialData: initial });
  const { health, sermons, error } = data;
  const { uploaded } = Route.useSearch();

  return (
    <div className="mx-auto max-w-5xl px-4 py-6 sm:px-8 sm:py-8">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Sermons</h1>
          <p className="mt-0.5 text-sm text-muted">Upload Sunday's recording and Studio edits it into a finished sermon.</p>
        </div>
        <div className="flex items-center gap-3">
          <SystemStatus health={health} error={error} />
          <Link to="/upload" className="btn-primary">
            Upload sermon
          </Link>
        </div>
      </header>

      <section aria-label="Sermon list" className="overflow-hidden rounded-xl border border-line bg-white">
        {sermons.length === 0 ? (
          <EmptyState reachable={Boolean(health?.db.ok)} />
        ) : (
          <table className="w-full text-left text-sm">
            <thead className="border-b border-line text-xs text-muted">
              <tr>
                <th className="px-4 py-2.5 font-medium">Title</th>
                <th className="px-4 py-2.5 font-medium">Preached</th>
                <th className="px-4 py-2.5 text-right font-medium">Length</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {sermons.map((s) => {
                const note = missingClipsNote(s.hasOpeningClip, s.hasClosingClip);
                return (
                  <tr key={s.id} data-testid="sermon-row" className={s.id === uploaded ? "bg-brand/5" : "hover:bg-canvas"}>
                    <td className="px-4 py-3">
                      <Link to="/sermons/$sermonId" params={{ sermonId: s.id }} className="font-medium hover:underline">
                        {s.title}
                      </Link>
                      {note && <p className="mt-0.5 text-xs text-muted">{note}</p>}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-muted tabular-nums">{formatPreachedOn(s.preachedOn)}</td>
                    <td className="px-4 py-3 text-right whitespace-nowrap text-muted tabular-nums" data-testid="sermon-length">
                      {s.durationSeconds != null ? (
                        <span title={`Raw recording ${formatDuration(s.rawDurationSeconds)}`}>{formatDuration(s.durationSeconds)} edited</span>
                      ) : (
                        formatDuration(s.rawDurationSeconds)
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <SermonStatusBadge status={s.status} />
                    </td>
                  </tr>
                );
              })}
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
            <Link to="/upload" className="font-medium text-brand hover:underline">
              Upload Sunday's recording
            </Link>{" "}
            to make your first edited sermon.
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
