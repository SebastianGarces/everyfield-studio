import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { SermonStatusBadge, SystemStatus } from "../components/status";
import { quotedEnd } from "../components/confirm-delete";
import { Cover, Icon } from "../components/ui";
import { fetchOverview, overviewQuery } from "../lib/api";
import { formatDuration, formatPreachedOn, missingClipsNote } from "../lib/format";

interface HomeSearch {
  /** The sermon just made, highlighted in the list. */
  uploaded?: string;
  /** The name of the sermon or church just deleted. */
  deleted?: string;
  /** Deleting the church couldn't reach Google to take back Studio's YouTube access. */
  google?: "unreachable";
}

export const Route = createFileRoute("/")({
  validateSearch: (search: Record<string, unknown>): HomeSearch => ({
    ...(typeof search.uploaded === "string" ? { uploaded: search.uploaded } : {}),
    ...(typeof search.deleted === "string" ? { deleted: search.deleted } : {}),
    ...(search.google === "unreachable" ? { google: "unreachable" as const } : {}),
  }),
  loader: () => fetchOverview(),
  component: SermonsPage,
});

function SermonsPage() {
  const initial = Route.useLoaderData();
  const { data } = useQuery({ ...overviewQuery, initialData: initial });
  const { health, sermons, error } = data;
  const { uploaded, deleted, google } = Route.useSearch();
  const editing = sermons.filter((s) => s.status === "processing").length;

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-8 sm:py-8">
      <header className="grain grain-soft relative overflow-hidden rounded-3xl bg-surface px-6 py-8 ring-1 ring-line ring-inset sm:px-10 sm:py-12">
        <div className="aurora motion-safe:animate-drift" />
        <div className="relative flex flex-wrap items-end justify-between gap-6">
          <div className="max-w-xl">
            <p className="text-xs font-medium tracking-[0.14em] text-ink/70 uppercase">Library</p>
            <h1 className="mt-2 text-3xl font-semibold tracking-tight text-balance sm:text-4xl">Sermons</h1>
            <p className="mt-2 text-sm text-ink/75 text-pretty sm:text-base">
              Upload Sunday's recording. Studio cuts the sermon out of the service, evens the sound and makes vertical clips for you to check.
            </p>
          </div>
          <div className="flex flex-col items-end gap-3">
            <Link to="/upload" className="btn-create px-5 py-2.5 text-[15px]">
              <Icon name="upload" />
              Upload sermon
            </Link>
            <SystemStatus health={health} error={error} />
          </div>
        </div>
      </header>

      {deleted && (
        <p role="status" className="note-ok mt-6" data-testid="deleted-notice">
          Deleted {quotedEnd(deleted, ".")}
        </p>
      )}
      {google === "unreachable" && (
        <p role="alert" className="note-warn mt-3" data-testid="google-unreachable">
          Studio couldn't reach Google to remove its access to your YouTube channel. Remove Everyfield Studio at{" "}
          <a href="https://myaccount.google.com/permissions" target="_blank" rel="noreferrer" className="font-medium underline underline-offset-2">
            myaccount.google.com/permissions
          </a>
          .
        </p>
      )}

      <section aria-label="Sermon list" className="mt-8">
        <div className="mb-3 flex items-baseline justify-between px-1">
          <h2 className="text-sm font-medium text-muted">
            {sermons.length} {sermons.length === 1 ? "sermon" : "sermons"}
            {editing > 0 && <span className="text-faint"> · {editing} editing now</span>}
          </h2>
        </div>
        {sermons.length === 0 ? (
          <EmptyState reachable={Boolean(health?.db.ok)} />
        ) : (
          <ul className="divide-y divide-line overflow-hidden rounded-2xl bg-surface ring-1 ring-line ring-inset">
            {sermons.map((s) => {
              const note = missingClipsNote(s.hasOpeningClip, s.hasClosingClip);
              const fresh = s.id === uploaded;
              return (
                <li
                  key={s.id}
                  data-testid="sermon-row"
                  className={`group relative flex items-center gap-4 px-3 py-3 transition-colors duration-150 sm:px-4 ${fresh ? "bg-brand/[0.08]" : "hover:bg-white/[0.04]"}`}
                >
                  <Cover id={s.id} className={`relative size-14 shrink-0 rounded-xl ${s.status === "processing" ? "shimmer" : ""}`}>
                    <span className="absolute inset-0 grid place-items-center opacity-0 transition-opacity duration-150 group-hover:opacity-100">
                      <span className="grid size-8 place-items-center rounded-full bg-black/50 backdrop-blur-sm">
                        <Icon name="play" className="size-3.5 translate-x-px" />
                      </span>
                    </span>
                  </Cover>
                  <div className="min-w-0 flex-1">
                    <Link
                      to="/sermons/$sermonId"
                      params={{ sermonId: s.id }}
                      className="block truncate font-medium after:absolute after:inset-0 after:content-['']"
                    >
                      {s.title}
                    </Link>
                    <p className="mt-0.5 truncate text-sm text-muted">
                      {formatPreachedOn(s.preachedOn)}
                      {note && <span className="text-faint"> · {note}</span>}
                    </p>
                  </div>
                  <span className="hidden text-sm text-muted tabular-nums sm:block" data-testid="sermon-length">
                    {s.durationSeconds != null ? (
                      <span title={`Raw recording ${formatDuration(s.rawDurationSeconds)}`}>{formatDuration(s.durationSeconds)} edited</span>
                    ) : (
                      formatDuration(s.rawDurationSeconds)
                    )}
                  </span>
                  <span className="w-20 text-right">
                    <SermonStatusBadge status={s.status} />
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

function EmptyState({ reachable }: { reachable: boolean }) {
  return (
    <div className="panel px-6 py-16 text-center">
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
            Start the database and API: <code className="kbd">bun run db:up && bun run dev</code>.
          </>
        )}
      </p>
    </div>
  );
}
