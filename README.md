# Everyfield Studio

Turns a church's raw sermon recording into published media: an auto-edited master with optional opening and closing
bumpers, a YouTube upload, a podcast RSS feed, and downloadable 9:16 vertical Reels.

A Bun workspaces monorepo:

```
apps/
  api/        Bun HTTP API + job worker (ffmpeg pipeline)
  web/        TanStack Start (Router + Query) + React 19 + Tailwind v4
packages/
  db/         Drizzle ORM schema, migrations, seed, test-database helper
  shared/     Domain types, job state machine, Zod API contracts
docker-compose.yml   Local Postgres 17 on 127.0.0.1:54329
```

## Requirements

- Bun 1.4+
- Docker (for Postgres)
- ffmpeg and ffprobe on `PATH` (`brew install ffmpeg`), for the job worker and the pipeline test

## Setup

```sh
bun install
cp .env.example .env     # local-only values; every one has a working default
bun run db:up            # Postgres 17 in Docker on 127.0.0.1:54329 (waits until healthy)
bun run db:migrate       # apply packages/db/drizzle migrations
bun run db:seed          # optional: one demo church with its settings
```

Postgres listens on host port **54329**, not 5432, so it doesn't clash with other local Postgres instances. Change it
with `STUDIO_DB_PORT` and `DATABASE_URL` in `.env`.

## Develop

```sh
bun run dev              # API + job worker on http://localhost:3001, web on http://localhost:3000
bun run worker           # a standalone job worker (extra capacity; `dev` already runs one)
```

- `GET http://localhost:3001/health` returns 200 with `db.ok: true`, or 503 with the reason when Postgres is down.
- The web shell at http://localhost:3000 shows API and database status and the sermon list. It reaches the API through
  TanStack Start server functions (`API_URL`), so the browser never calls the API directly.

## Demo machine

- **Transcript:** install whisper.cpp (`brew install whisper-cpp`) and put a ggml model (e.g. `ggml-base.en.bin`) in
  `~/models/whisper`, or set `STUDIO_WHISPER_MODEL` to its path (`~` works). The API logs `speech-to-text: …` at
  startup. Without a model, sermon boundaries come from the audio alone, the sermon page says "Check the start", and
  clips are off. A failing transcriber falls back to audio only.
- **Clips** start 0.4 s before their first word and end 0.4 s after their last (judge, rule picks and Trim alike),
  less when another word is closer: the pad stops 0.05 s short of the neighbouring word and never leaves the sermon.
  whisper's word times touch (a pause hides inside the word before it), so Make clips first moves each word
  boundary onto the pause the audio shows there (`clips/align.ts`). `bun scripts/repad-clips.ts --sermon=<id>`
  (from `apps/api`, app running) re-cuts a sermon's existing clips this way, same picks, no AI call.
- **Clips** need the same whisper.cpp model for their captions (word times from `-ml 1 -sow`; `-dtw` was measured later, see `transcriber.ts`).
  **Trim** on a clip previews a new start and end live from the edited master (the clip's 9:16 crop as CSS, the
  captions it will get) on a zoomable timeline; only Save renders. It reads the words Make clips cached, so it needs
  no transcriber of its own.
- **Caption timing (optional, recommended):** a local forced aligner puts each caption word on its first letter
  (wav2vec2 CTC, `facebook/wav2vec2-base-960h`). Install it once, for your user only (no sudo, nothing global):
  `bun run --filter @studio/api aligner:setup`. It needs `uv`, makes a virtualenv and
  downloads about 360 MB of model plus about 540 MB of Python packages (torch) into
  `~/.cache/everyfield-studio/aligner` (or `STUDIO_ALIGNER_HOME`); the first run takes about a minute. The API logs
  `caption aligner: …` at startup. Without it, Make clips times captions with whisper (several times less precise) and
  says so; a clip whose alignment fails falls back to whisper for that clip and logs it. See `apps/api/aligner/`.
- **AI** defaults to ChatGPT through the local Codex CLI (`gpt-6.3-astra`, medium effort). Sign in with
  ChatGPT using `codex login` as the worker account. Keep Node on PATH when using the npm launcher.
  The selected provider receives transcript text for sermon start, benediction, pause review, clips and copy.
  Codex runs read-only and ephemeral with user config ignored. It still uses the login in `CODEX_HOME`.
  - Set `STUDIO_AI=claude` to switch back to Claude Code (Opus, medium). Set `STUDIO_AI=codex` or
    `STUDIO_AI=chatgpt` to return. Clear model and effort overrides when switching and restart the API and workers.
    Check the startup line for the selected model. Both CLIs use local sign-in with API keys excluded.
  - `STUDIO_AI=off`, an unknown provider or a missing selected CLI disables AI. Studio keeps rule-based
    edits and existing titles. It never switches providers automatically. Tests default to AI off.
  - **Clip judge:** reads the transcript and chooses the 3–5 clips by complete idea (setup and payoff), not by length,
    with a one-line reason each. Code moves each clip's ends onto whole sentences, checks it (30 s to 3:00, the most
    YouTube Shorts and Instagram Reels take; no overlap, no swear words) and asks once more with the problems; if it still fails,
    times out or the CLI is missing, the rule picker chooses and the step says "AI judge unavailable".
  - **Publishing copy:** a YouTube title (60 characters or fewer) and description (summary, scripture cited, chapters,
    church name) that prefill the YouTube form, and a title and social caption with hashtags for each clip. All of it
    stays editable and nothing is published on its own; if it fails, the usual titles stay ("AI copy unavailable").
  - **Caption corrections:** the same call names words speech-to-text misheard ("naval" for "navel"). Code accepts
    only one word for one word that sounds alike (same Soundex code, at most two letters different), at most five
    per clip; it never rewords. Accepted fixes change the cached words before captions are built (Trim keeps them),
    and each changed word keeps whisper's text in `heard`. Existing clips: `bun scripts/correct-captions.ts
    --sermon=<id> [--dry-run]` (from `apps/api`, app running; one copy call; lines the pastor edited stay).

  Override the binary with `STUDIO_CODEX_BIN` or `STUDIO_CLAUDE_BIN`. Set `STUDIO_AI_MODEL` and
  `STUDIO_AI_EFFORT` to values supported by the selected CLI and model. Codex always gets an explicit effort.
  `STUDIO_AI_TIMEOUT_SECONDS` defaults to 600 for Opus and 180 otherwise. Evaluate on a cached transcript with
  `bun apps/api/scripts/clip-judge-eval.ts <words-rN.json> [--effort=medium] [--church=…] [--markdown=out.md]`.

  **Cost:** every model call goes through one wrapper (`apps/api/src/ai/metered.ts`; `ai/wrapper.test.ts` fails on a
  call that goes around it) and is recorded in the `ai_usage` table: feature, sermon, model, input/output/cache
  tokens, cost when reported, duration, and success or failure. The sermon page shows an "AI usage" panel
  (this sermon and all sermons); `bun apps/api/scripts/ai-usage.ts [--sermon=<id>] [--json]` prints the same per
  sermon. Dollar totals include only Claude’s API list-price estimates. Codex reports tokens and no price,
  so its calls have null cost and contribute no dollars to totals.
- **Podcast feed:** the API serves the feed, its episode MP3s and its cover on a second listener,
  `STUDIO_PUBLIC_PORT` (default 3002), and nothing else (`/api` and `/media` answer 404 there). Point the tunnel at
  that port, never at the API (3001) or the web app (3000), which both listen on localhost only and have no sign-in.
  Set `STUDIO_PUBLIC_BASE_URL` to the tunnel's stable HTTPS URL (a named tunnel, not one that changes on restart) and
  `STUDIO_PODCAST_OWNER_EMAIL` before submitting the feed. `PUBLIC_BASE_URL`, the variable's old name, still works
  for now and logs a warning.
- **YouTube (Settings → Connections):** Studio reads Google sign-in credentials from the process environment only:
  `YOUTUBE_CLIENT_ID` and `YOUTUBE_CLIENT_SECRET` (an OAuth "Web application" client in a Google Cloud project in
  Testing mode, YouTube Data API v3 enabled, the church's Google account added as a test user), and optionally
  `YOUTUBE_REDIRECT_URI` (default `http://localhost:$WEB_PORT/api/youtube/callback`; register that exact URI on the
  client). Without both, Connections and the Post / Publish views show YouTube as **Not set up yet** with nothing to
  click. With them, the pastor clicks Connect YouTube on Connections, on a clip's Post tab or on the sermon's Publish
  view, signs in, and comes back to the same page; a cancelled or failed sign-in is kept on the church
  (`church_settings.youtube_connect_problem`) and shown with Try again until a connect succeeds or he disconnects.
  Disconnect deletes the tokens and asks Google to revoke them. Each post is Private, Unlisted or Public (Private by
  default), or scheduled with Publish on (`status.publishAt`: it goes up Private and YouTube makes it public then).
- **YouTube tokens are encrypted** (AES-256-GCM) with a key Studio makes on first run in
  `~/.config/everyfield-studio/token.key` (readable only by you; `STUDIO_TOKEN_KEY_FILE` moves it). **Back up the key
  file together with the database.** A database restored without its key keeps the connection but can't open its
  tokens, so YouTube has to be connected again. Keep both copies outside the repository:

  ```sh
  mkdir -p ~/studio-backups && chmod 700 ~/studio-backups && cd ~/studio-backups
  docker compose -f ~/dev/everyfield-studio/docker-compose.yml exec -T postgres pg_dump -U studio studio > studio-$(date +%F).sql
  cp ~/.config/everyfield-studio/token.key token-$(date +%F).key && chmod 600 studio-*.sql token-*.key
  ```

  A build from before the encryption (#22) started against an encrypted database can't read the token columns
  (`*_sealed` since migration 0010): its YouTube actions fail, and the connection stays. Give other checkouts their
  own database anyway (`verify` skill).
- **Build on the machine that runs it.** `bun run build` copies the native caption renderer (`@resvg/resvg-js`) for
  the build machine's platform only (darwin-arm64 on an Apple Silicon Mac). A `dist/` built there fails at import on
  an Intel Mac or Linux; run `bun install && bun run build` on the target machine instead of copying `dist/`.
- **Caption styles and branding (Remotion), on by default.** Each clip wears one of seven styles (`packages/captions`:
  Captions only, Karaoke + banner, Bold all-caps, Pop, Clean, On air, Glow) with the church's branding (Settings >
  Branding: logo, 1 to 3 colors, a bundled font, speaker name). The pastor picks a style per clip or sets the church
  default from a clip's **Style** tab, which plays every style on that clip live in the browser (`@remotion/player`
  over a half-size copy of the clip without captions). Make clips copies the church's style onto each new clip; the
  branding is read at render time, so new and re-rendered clips use the latest. Clips made before styles follow the
  church's style when they render again; their files don't change until then. Remotion draws only the graphics as a
  transparent PNG sequence and the same ffmpeg pass overlays it, so crop, fades, loudness and encode don't change.
  `STUDIO_CAPTION_RENDERER=resvg` is the kill switch back to the old captions. Fonts are bundled (SIL OFL,
  `packages/captions/public/fonts`; the web app serves the same files at `/fonts/*`) and the logo is read from local
  media storage, so nothing is fetched at render time. Pop takes about twice as long to make as the others, so it can
  be picked for one clip but never set as the church default. A logo uploaded in Branding is staged until Save.
  Remotion needs its headless Chrome (chrome-headless-shell, ~140 MB download, ~460 MB on disk) in
  `apps/api/node_modules/.remotion`, the folder under the API's working directory. Fetch it once, online, before
  restarting on a new version: `bun run --filter '@studio/api' remotion:browser`, then check that
  `apps/api/node_modules/.remotion/chrome-headless-shell` exists. The worker also checks at start and downloads it in
  the background if missing (logged, never fatal). If Chrome can't be downloaded or started, the render fails with one
  plain line on the clip (the full error is in the worker log) and retries; there's no automatic fallback, so set
  `STUDIO_CAPTION_RENDERER=resvg` and restart to get clips out with the old captions. On Linux Chrome needs the usual
  shared libraries (nss, atk, cups, gbm). Remotion is
  free for teams of up to 3 people; past that it needs a company license. `STUDIO_REMOTION_CONCURRENCY` sets Chrome
  tabs per render. Render a real clip through the handler against a throwaway database:
  `bun apps/api/scripts/caption-proof.ts <master.mp4> <clip.json> <words.json> <out>`.
- **Run with `bun run build && bun run start`, not `dev`.** `dev` restarts the API and worker on every file save; a
  render in progress is stopped and starts over from the beginning (no attempt is lost, and no half-written master
  is kept, but a 90-minute render begins again).
- **Start the live app with `scripts/live.sh start`, and stop it with `scripts/live.sh stop`.** `nohup bun run start &`
  stays in the process group of the shell, terminal or agent that ran it, so tearing that down stops the app, and its
  log says only `script "start" was terminated by signal SIGTERM`. `live.sh` runs the app in a session of its own,
  logs to `~/studio-backups/app-<commit>-<time>.log`, and writes each stop and who asked for it into that log. A
  SIGTERM with no `live.sh stop` line above it came from outside the script. `scripts/live.sh status` shows what
  holds :3000 and :3001.
- **`scripts/live.sh start` applies the database migrations first.** It runs `bun run db:migrate` and writes the
  output into the app's log. If a migration fails, the app is not started, and the end of the log is printed. No
  separate `db:migrate` step is needed when deploying. `scripts/live.sh migrate` runs the migration step on its own.

## Check, test, build

```sh
bun run typecheck        # tsc in every workspace
bun test                 # every test; DB tests skip themselves when Postgres is unreachable
bun run check            # typecheck + tests with STUDIO_REQUIRE_DB=1 (a missing DB fails) + production build
bun run build            # api → apps/api/dist, web → apps/web/dist
bun run start            # run the production builds (API :3001, web :3000)
```

Database tests never touch your dev rows. Each test file creates a throwaway database (`studio_test_*`), migrates it,
and drops it at the end (`packages/db/src/testing.ts`). The pipeline test makes a synthetic service with ffmpeg
(songs, announcements, a sermon with pauses) and runs upload → edit → nudge → re-render end to end.

## Database

| Command | What it does |
|---|---|
| `bun run db:up` / `db:down` | Start or stop the Postgres container (data stays in the `studio-pgdata` volume) |
| `bun run db:generate` | Write a new SQL migration after editing `packages/db/src/schema.ts` (commit it) |
| `bun run db:migrate` | Apply migrations |
| `bun run db:push` | Push the schema directly, with no migration file (local prototyping only) |
| `bun run db:seed` | Idempotent demo seed |

Tables: `churches`, `church_settings` (podcast and YouTube defaults), `bumpers`, `sermons`, `clips`,
`processing_jobs`.

## API (Slice 1)

| Method and path | What it does |
|---|---|
| `GET /health` | Status, DB ping and latency |
| `GET /api/sermons?churchId=` | Latest 50 sermons |
| `POST /api/sermons` | Create a sermon: `{ churchId, title, preacher?, preachedOn? }` |
| `POST /api/sermons/:id/upload?openingBumperId=&closingBumperId=` | Request body is the raw video file. Stores it and enqueues `auto_edit` |
| `GET /api/sermons/:id/jobs` | Pipeline job status |
| `POST /api/sermons/:id/clips` | `{ title, startSeconds, endSeconds }` (≤180 s). Enqueues a 9:16 `reel_render` |
| `GET /podcast/:churchSlug/feed.xml` | Podcast RSS with MP3 enclosures |
| `GET /media/*` | Stored media; reels download as attachments |

The pipeline: `auto_edit` (bumpers + sermon → normalized 1080p master with loudness normalization). `reel_render`
renders 1080×1920 clips. Publishing happens only on a click: `youtube_upload` (the sermon), `clip_youtube_upload`
(one clip render) and `podcast_publish` (MP3 for the feed). Connections: `GET /api/churches/:id/connections`,
`DELETE /api/churches/:id/youtube` (Disconnect), `GET /api/youtube/connect?churchId&returnTo`,
`GET /api/youtube/callback`, and `POST /api/clips/:id/youtube` (`{ captionRevision, title, description }`).

## Agents

See [AGENTS.md](AGENTS.md) for the repo rules and which skill (`.agents/skills`) to use for which task.
