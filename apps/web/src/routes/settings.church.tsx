import type { ChurchDetail } from "@studio/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { ConfirmDelete, plural } from "../components/confirm-delete";
import { Icon } from "../components/ui";
import { churchesQuery, churchQuery, deleteChurch } from "../lib/api";

export const Route = createFileRoute("/settings/church")({
  // One church per Studio for now (no sign-in yet): the first church.
  loader: async ({ context }) => {
    const { churches } = await context.queryClient.ensureQueryData(churchesQuery);
    const church = churches[0] ?? null;
    return { church: church ? await context.queryClient.ensureQueryData(churchQuery(church.id)) : null };
  },
  head: () => ({ meta: [{ title: "Church · Everyfield Studio" }] }),
  component: ChurchPage,
});

function ChurchPage() {
  const loaded = Route.useLoaderData();
  const { data } = useQuery({ ...churchQuery(loaded.church?.id ?? ""), initialData: loaded.church ?? undefined, enabled: Boolean(loaded.church) });

  return (
    <div className="mx-auto max-w-4xl px-4 py-6 sm:px-8 sm:py-8">
      <header>
        <p className="text-xs font-medium tracking-[0.14em] text-faint uppercase">Settings</p>
        <h1 className="mt-1.5 text-3xl font-semibold tracking-tight">Church</h1>
        <p className="mt-2 max-w-xl text-sm text-muted text-pretty">Your church in Studio, and everything Studio keeps for it.</p>
      </header>
      {!data ? (
        <p className="note-muted mt-8" data-testid="no-church">
          There's no church in Studio.
        </p>
      ) : (
        <>
          <section aria-labelledby="church-holds" className="mt-8">
            <h2 id="church-holds" className="mb-3 px-1 text-sm font-medium text-muted">
              {data.name}
            </h2>
            <dl className="grid grid-cols-2 gap-2 md:grid-cols-4" data-testid="church-holds">
              {(
                [
                  ["Sermons", String(data.holds.sermons)],
                  ["Clips", String(data.holds.clips)],
                  ["Podcast episodes", String(data.holds.podcastEpisodes)],
                  ["YouTube", data.holds.youtubeChannel ?? "Not connected"],
                ] as const
              ).map(([k, v]) => (
                <div key={k} className="min-w-0 rounded-2xl bg-surface px-4 py-3 ring-1 ring-line ring-inset">
                  <dt className="text-xs text-faint">{k}</dt>
                  <dd className="mt-1 truncate font-medium tabular-nums" title={v}>
                    {v}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
          <DeleteChurch church={data} />
        </>
      )}
    </div>
  );
}

function DeleteChurch({ church }: { church: ChurchDetail }) {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: (typed: string) => deleteChurch(church.id, typed),
    onSuccess: async (result) => {
      await navigate({ to: "/", search: { deleted: church.name, ...(result.youtube === "unreachable" ? { google: "unreachable" as const } : {}) } });
      // Every page's data belonged to the church: load it all again.
      await queryClient.resetQueries({ queryKey: ["studio"] });
    },
  });
  const h = church.holds;

  return (
    <section aria-labelledby="delete-church" className="mt-8">
      <h2 id="delete-church" className="mb-3 px-1 text-sm font-medium text-muted">
        Delete
      </h2>
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl bg-surface p-5 ring-1 ring-danger/30 ring-inset sm:px-6" data-testid="delete-church">
        <div className="min-w-0 flex-1 basis-72">
          <h3 className="font-semibold tracking-tight">Delete church and all its data</h3>
          <p className="mt-0.5 text-sm text-muted text-pretty">
            Deletes {church.name} from Studio, with every sermon, clip and recording, and disconnects YouTube. Videos already on YouTube stay there.
          </p>
        </div>
        <button type="button" className="btn-secondary text-danger" onClick={() => setOpen(true)} data-testid="delete-church-open">
          <Icon name="trash" className="size-3.5" />
          Delete church…
        </button>
      </div>
      {open && (
        <ConfirmDelete
          title={`Delete ${church.name} and everything Studio holds for it?`}
          confirmLabel="Delete church"
          pendingLabel="Deleting…"
          typeToConfirm={church.name}
          pending={remove.isPending}
          error={remove.error}
          onConfirm={(typed) => remove.mutate(typed)}
          onClose={() => {
            setOpen(false);
            remove.reset();
          }}
          testId="delete-church-dialog"
        >
          <p>Studio deletes:</p>
          <ul className="list-disc space-y-1 pl-5" data-testid="delete-church-list">
            {h.sermons > 0 && (
              <li>
                {h.sermons === 1 ? "1 sermon, with its recording, edited video, transcript and thumbnail" : `${h.sermons} sermons, with their recordings, edited videos, transcripts and thumbnails`}
              </li>
            )}
            {h.clips > 0 && <li>{plural(h.clips, "clip")}</li>}
            <li>Opening and closing clips</li>
            <li>The podcast feed{h.podcastEpisodes > 0 ? ` and its ${plural(h.podcastEpisodes, "episode")}` : ""}. Its link stops working.</li>
            {h.youtubeChannel && <li>The YouTube connection to {h.youtubeChannel}. Studio asks Google to remove its access.</li>}
            <li>The church's name and settings</li>
          </ul>
          <p className="note-warn" data-testid="delete-church-youtube">
            Videos already on YouTube are not deleted.
            {h.youtubeVideos > 0 && ` ${h.youtubeVideos === 1 ? "1 video stays" : `${h.youtubeVideos} videos stay`} on ${h.youtubeChannel ?? "YouTube"}.`} To remove a video, delete it in
            YouTube Studio.
          </p>
          <p className="font-medium text-ink">You can't undo this.</p>
        </ConfirmDelete>
      )}
    </section>
  );
}
