import type { ConnectionsResponse } from "@studio/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { CONNECT_PROBLEM_TEXT, ConnectYouTubeButton, problemFromNotice } from "../components/connect-youtube";
import { Icon, type IconName } from "../components/ui";
import { churchesQuery, connectionsQuery, disconnectYouTube } from "../lib/api";

const PATH = "/settings/connections";

export const Route = createFileRoute("/settings/connections")({
  validateSearch: (search: Record<string, unknown>): { youtube?: string } => (typeof search.youtube === "string" ? { youtube: search.youtube } : {}),
  // One church per Studio for now (no sign-in yet): Connections are the first church's.
  loader: async ({ context }) => {
    const { churches } = await context.queryClient.ensureQueryData(churchesQuery);
    const church = churches[0] ?? null;
    const connections = church ? await context.queryClient.ensureQueryData(connectionsQuery(church.id)) : null;
    return { church, connections };
  },
  head: () => ({ meta: [{ title: "Connections · Everyfield Studio" }] }),
  component: ConnectionsPage,
});

function ConnectionsPage() {
  const loaded = Route.useLoaderData();
  const { youtube: notice } = Route.useSearch();
  const churchId = loaded.church?.id ?? "";
  const { data } = useQuery({ ...connectionsQuery(churchId), initialData: loaded.connections ?? undefined, enabled: Boolean(loaded.church) });

  return (
    <div className="mx-auto max-w-4xl px-4 py-6 sm:px-8 sm:py-8">
      <header>
        <p className="text-xs font-medium tracking-[0.14em] text-faint uppercase">Settings</p>
        <h1 className="mt-1.5 text-3xl font-semibold tracking-tight">Connections</h1>
        <p className="mt-2 max-w-xl text-sm text-muted text-pretty">Where Studio sends your sermons and clips. Each one is set up once.</p>
      </header>

      {!data ? (
        <p className="note-muted mt-8">Upload a sermon first. Connections belong to the church it's for.</p>
      ) : (
        <>
          {notice === "connected" && data.youtube.status === "connected" && (
            <p role="status" className="note-ok mt-6" data-testid="youtube-connected-notice">
              YouTube connected.
            </p>
          )}
          <Section title="Publishing">
            <YouTubeRow data={data} notice={notice} />
            <PodcastRow podcast={data.podcast} />
          </Section>
          <Section title="Coming soon">
            <SoonRow icon="camera" name="Instagram" detail="Post clips as Reels." />
            <SoonRow icon="film" name="YouTube Shorts scheduling" detail="Plan clips as Shorts across the week." />
            <SoonRow icon="note" name="TikTok" detail="Post clips to the church's TikTok." />
            <p className="px-5 py-3.5 text-xs text-faint sm:px-6">Until then, download a clip from its Watch tab and post it yourself.</p>
          </Section>
        </>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = `section-${title.toLowerCase().replace(/\W+/g, "-")}`;
  return (
    <section aria-labelledby={id} className="mt-8">
      <h2 id={id} className="mb-3 px-1 text-sm font-medium text-muted">
        {title}
      </h2>
      <ul className="divide-y divide-line overflow-hidden rounded-2xl bg-surface ring-1 ring-line ring-inset">{children}</ul>
    </section>
  );
}

const TILE: Record<string, string> = {
  youtube: "bg-[oklch(0.6_0.22_27)] text-white",
  podcast: "grain bg-ember text-white",
  soon: "bg-white/[0.06] text-faint",
};

function Row({ testId, tile, icon, name, detail, state, children }: { testId: string; tile: string; icon: IconName; name: string; detail: ReactNode; state?: ReactNode; children?: ReactNode }) {
  return (
    <li className="px-5 py-5 sm:px-6" data-testid={testId}>
      <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
        <span aria-hidden className={`grid size-10 shrink-0 place-items-center overflow-hidden rounded-xl ${tile}`}>
          <Icon name={icon} className="size-[18px]" />
        </span>
        <div className="min-w-0 flex-1 basis-56">
          <h3 className="font-semibold tracking-tight">
            {name}
          </h3>
          <div className="mt-0.5 text-sm text-muted text-pretty">{detail}</div>
        </div>
        {state && <div className="flex shrink-0 flex-wrap items-center gap-3 max-sm:w-full max-sm:pl-14">{state}</div>}
      </div>
      {children && <div className="mt-4 space-y-4 sm:pl-14">{children}</div>}
    </li>
  );
}

function Pill({ tone, children, testId }: { tone: "ok" | "muted" | "soon"; children: ReactNode; testId?: string }) {
  const cls = {
    ok: "bg-ok/10 text-[oklch(0.9_0.08_160)] ring-ok/25",
    muted: "bg-white/[0.05] text-muted ring-line",
    soon: "bg-white/[0.04] text-faint ring-line",
  }[tone];
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium whitespace-nowrap ring-1 ring-inset ${cls}`} data-testid={testId}>
      {tone === "ok" && <span aria-hidden className="size-1.5 rounded-full bg-ok" />}
      {children}
    </span>
  );
}

function YouTubeRow({ data, notice }: { data: ConnectionsResponse; notice?: string }) {
  const yt = data.youtube;
  const qc = useQueryClient();
  const disconnect = useMutation({
    mutationFn: () => disconnectYouTube(data.churchId),
    onSettled: () => qc.invalidateQueries({ queryKey: connectionsQuery(data.churchId).queryKey }),
  });
  const base = { testId: "connection-youtube", tile: TILE.youtube!, icon: "play" as const, name: "YouTube" };

  if (yt.status === "not_set_up") {
    return (
      <Row {...base} detail="Post sermons and clips to the church's channel." state={<Pill tone="muted" testId="youtube-state">Not set up yet</Pill>}>
        <p className="text-sm text-faint">Studio can't sign in to YouTube yet. There's nothing to do here for now.</p>
      </Row>
    );
  }
  if (yt.status === "connected") {
    return (
      <Row
        {...base}
        detail={
          <>
            {yt.email && (
              <span className="block">
                Signed in as <span className="font-medium break-all text-ink" data-testid="youtube-email">{yt.email}</span>
              </span>
            )}
            {yt.channel ? (
              <span className="block">
                Posting to <span className="font-medium text-ink" data-testid="youtube-channel">{yt.channel.title}</span> ·{" "}
                <a
                  href={yt.channel.url}
                  target="_blank"
                  rel="noreferrer"
                  className="font-medium text-ink underline decoration-white/30 underline-offset-[3px] hover:decoration-brand"
                  data-testid="youtube-channel-link"
                >
                  View on YouTube
                </a>
                . You choose who can see each post.
              </span>
            ) : (
              <span className="block" data-testid="youtube-channel-pending">
                The channel name shows here after your first post.
              </span>
            )}
          </>
        }
        state={
          <>
            <Pill tone="ok" testId="youtube-state">Connected</Pill>
            <button type="button" className="btn-secondary" onClick={() => disconnect.mutate()} disabled={disconnect.isPending} data-testid="youtube-disconnect">
              {disconnect.isPending ? "Disconnecting…" : "Disconnect"}
            </button>
          </>
        }
      >
        {disconnect.error && (
          <p role="alert" className="note-danger">
            {disconnect.error.message}
          </p>
        )}
      </Row>
    );
  }
  const problem = yt.problem ?? problemFromNotice(notice);
  return (
    <Row
      {...base}
      detail="Post sermons and clips to the church's channel. Sign in with the church's YouTube account once."
      state={
        <>
          <Pill tone="muted" testId="youtube-state">{problem === "revoked" ? "Needs reconnecting" : "Not connected"}</Pill>
          {!problem && <ConnectYouTubeButton churchId={data.churchId} returnTo={PATH} />}
        </>
      }
    >
      {problem && (
        <div role="alert" className="note-danger flex flex-wrap items-center justify-between gap-3" data-testid="youtube-problem">
          <p className="min-w-0 flex-1 basis-60">{CONNECT_PROBLEM_TEXT[problem]}</p>
          <ConnectYouTubeButton churchId={data.churchId} returnTo={PATH} label={problem === "revoked" ? "Reconnect YouTube" : "Try again"} />
        </div>
      )}
    </Row>
  );
}

function CopyLink({ url }: { url: string }) {
  const [copied, setCopied] = useState<"yes" | "failed" | null>(null);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label htmlFor="podcast-feed-url" className="sr-only">
        Podcast feed link
      </label>
      <input
        id="podcast-feed-url"
        readOnly
        value={url}
        onFocus={(e) => e.currentTarget.select()}
        className="field-input mt-0 min-w-0 flex-1 basis-64 font-mono text-[13px]"
        data-testid="podcast-feed-url"
      />
      <button
        type="button"
        className="btn-primary"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(url);
            setCopied("yes");
            setTimeout(() => setCopied(null), 2000);
          } catch {
            setCopied("failed");
          }
        }}
        data-testid="podcast-feed-copy"
      >
        <Icon name={copied === "yes" ? "check" : "copy"} className="size-3.5" />
        <span aria-live="polite">{copied === "yes" ? "Copied" : "Copy"}</span>
      </button>
      {copied === "failed" && <p className="w-full text-xs text-danger">Your browser blocked copying. Select the link and copy it by hand.</p>}
    </div>
  );
}

function Steps({ title, testId, steps }: { title: string; testId: string; steps: ReactNode[] }) {
  return (
    <div className="rounded-xl bg-white/[0.03] p-4 ring-1 ring-line ring-inset" data-testid={testId}>
      <h4 className="text-sm font-semibold">{title}</h4>
      <ol className="mt-2.5 space-y-2 text-sm text-muted">
        {steps.map((s, i) => (
          <li key={i} className="flex gap-2.5">
            <span aria-hidden className="mt-px grid size-5 shrink-0 place-items-center rounded-full bg-white/[0.07] font-mono text-[11px] text-ink">
              {i + 1}
            </span>
            <span className="min-w-0 text-pretty">{s}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

const ext = (href: string, label: string) => (
  <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-ink underline-offset-2 hover:underline">
    {label}
    <Icon name="external" className="size-3" />
  </a>
);

function PodcastRow({ podcast }: { podcast: ConnectionsResponse["podcast"] }) {
  return (
    <Row testId="connection-podcast" tile={TILE.podcast!} icon="mic" name="Podcast feed" detail="For Spotify and Apple Podcasts. Sermons you publish to the podcast are added to this feed.">
      <CopyLink url={podcast.feedUrl} />
      {!podcast.reachable && (
        <p className="note-warn" data-testid="podcast-feed-local">
          This link only works on this computer for now. Spotify and Apple Podcasts need a public link before you add the show.
        </p>
      )}
      {podcast.ownerEmailMissing && (
        <p className="note-warn" data-testid="podcast-owner-email-missing">
          Spotify emails a code to the show's owner to confirm it's yours, and no owner email is set yet. Ask whoever runs Studio to add one first.
        </p>
      )}
      <div className="grid gap-3 md:grid-cols-2">
        <Steps
          title="Add it to Spotify"
          testId="podcast-steps-spotify"
          steps={[
            <>Go to {ext("https://creators.spotify.com", "Spotify for Creators")} and sign in with the church's account.</>,
            <>Choose to add a show you already have, and paste the feed link.</>,
            <>Enter the code Spotify emails to the show's owner, then confirm.</>,
          ]}
        />
        <Steps
          title="Add it to Apple Podcasts"
          testId="podcast-steps-apple"
          steps={[
            <>Go to {ext("https://podcastsconnect.apple.com", "Apple Podcasts Connect")} and sign in with the church's Apple Account.</>,
            <>Click the plus button, choose New Show, then choose to add a show with an RSS feed.</>,
            <>Paste the feed link and submit. Apple checks the show within a few days.</>,
          ]}
        />
      </div>
      <p className="text-xs text-faint">You only do this once. After that, each sermon you publish to the podcast shows up in both apps on its own.</p>
    </Row>
  );
}

function SoonRow({ icon, name, detail }: { icon: IconName; name: string; detail: string }) {
  return <Row testId={`connection-${name.toLowerCase().replace(/\W+/g, "-")}`} tile={TILE.soon!} icon={icon} name={name} detail={detail} state={<Pill tone="soon">Coming soon</Pill>} />;
}
