---
name: verify-preview
description: "Apply when you verify a change as the independent verifier for Everyfield Studio. Run the exact head on its own portless preview against a throwaway local Postgres, check UI in Chromium and WebKit, probe TanStack Start server functions and the video job pipeline (upload, transcode, transcript, clip, publish) with a temporary script, publish the evidence, then record the review in the task tracker."
---

# Verify on a preview

You prove the change works. The author's summary is not evidence, but the author's proof is: read the
diff in full and judge the code, and open each proof the author recorded on the task
(not set up yet; ask the owner where tasks and proofs are recorded). Spot-check the author's proofs.
Re-run an author's check on a preview of the exact head only where a proof is unmet, missing or looks wrong. App
proof is the exception: for a diff that changes app code you capture it yourself (step 3). Run the full local check
suite, not a selection: `bun test` plus `bun run check` (typecheck, DB-required tests, production build; no lint or format yet).
You own the verdict. The Experience section may use the author's recorded measurements; re-measure where they look
wrong or missing.

Scripts are in `scripts/` next to this file. They need Node 24+ (Portless needs it), Bun, `gh`, `portless`, the
local env files of the main checkout and, for `publish.mjs`, the evidence env file (step 6). `capture.mjs` and
`design-match.mjs` load `playwright`, `sharp` and `axe-core` from the repository's own dev dependencies
(not added yet: run `bun add -d playwright sharp axe-core` at the repo root before first use). Every command below runs from any
checkout of this repo.

```bash
S=.agents/skills/verify-preview/scripts            # in your own checkout of main
E=$(git rev-parse --path-format=absolute --git-common-dir)/studio-evidence/<task>-verify/<sha7>
mkdir -p "$E"
```

Keep scripts, logs, screenshots, videos and media fixtures in `$E`, never in the repository.

## Browsers and processes

The machine has limited CPU and memory, and transcoding is heavy. Run one browser job at a time and close every
browser you start. These rules apply to every role that opens a browser.

- Run every scripted browser check under a timeout in its own process group, so a hung run cannot leak browsers:
  none yet. Until that wrapper exists, use
  `timeout 900 node ...` and record the PIDs you started.
- Interactive checks use agent-browser directly (see the `agent-browser` skill), never the Playwright MCP. Use one
  named session per task (`--session <task>-verify`). Chain the steps in one shell call with semantic locators
  instead of a snapshot and an `@ref` per step, and make every step prove something:

  ```bash
  agent-browser --session <task>-verify open <preview url>/<route> && \
  agent-browser --session <task>-verify find role button click --name "Create clip" && \
  agent-browser --session <task>-verify wait --fn "document.body.innerText.includes('Clip ready')" && \
  agent-browser --session <task>-verify errors
  ```

  Its `fill` does not read the value back (a date or time input stays empty and it still prints done): read it
  back yourself. `screenshot --full` at 390 or 1440 comes out narrower when the page scrolls; take viewport shots.
- Stop only processes you started, by PID or process group. Never stop processes by a name pattern
  (`pkill chrome`, `killall ffmpeg`): other agents' browsers and transcode workers run on the same machine.
- Before you end, none of your browsers, agent-browser sessions or job workers may still be running.

Install the pinned tools once per machine. Video recording and media fixtures need `ffmpeg` on `PATH`.

```bash
npm install -g agent-browser@0.39.1     # add --prefix "$(dirname "$(dirname "$(command -v node)")")" if npm's prefix points elsewhere
agent-browser install                    # Chrome for Testing for agent-browser
brew install ffmpeg                      # macOS
```

agent-browser drives Chrome only. WebKit parity stays in `capture.mjs`.

## Preview service rules

These rules sit on top of the `portless-preview` skill and apply to every role that runs a preview.

- An app whose auth or links trust one origin sets that origin to `${PREVIEW_URL}`: list those env names in
  `STUDIO_PREVIEW_ORIGIN_VARS` (comma list) and `preview.mjs` sets them; Portless replaces the value with the
  preview's own URL.
- Timing on a shared machine is noisy. Report each measurement with what else ran (other previews, transcodes), and
  do not call a single sample a proven miss or a qualifying pass.
- Slots: `PORTLESS_PREVIEW_LIMIT` (default 4 in `preview-slots.mjs`) caps concurrent previews. The supervisor reads
  the limit when it starts; restarting it stops every active preview, so never restart it while another agent's
  preview runs. Builders and verifiers come first. Never stop another workspace's preview.
- Tests of Portless itself never touch the shared service. Give the test a new temporary folder in
  `PORTLESS_STATE_DIR` and `PORTLESS_PREVIEW_DIR`, its own `PORTLESS_PORT` and `PORTLESS_PREVIEW_PORT`, and
  `PORTLESS_PREVIEW_HTTP=1`. Never restart, reinstall, `clean` or stop the shared service or its supervisor.

## 1. Read

Read your brief (the ask and the spec) and the full diff against the merge base. Read the requirements the task
names (not in the repo yet). Write down the behavior you will check before
you run anything. You are a fresh session that never shared context with the author.

For each route the diff touches, find it in the TanStack Router route tree
(`apps/web/src/routes` for TanStack file routes, server functions in `apps/web/src/lib`; API routes in `apps/api/src/routes`, dispatched by `apps/api/src/app.ts`) and note which loaders, server
functions and background jobs it reaches. Note the seed persona and seed media that reach each state
(`bun run db:seed` (`packages/db/src/seed.ts`): one synthetic church, `demo-community-church`, with three sermons; no auth or personas yet). When the spec and the app disagree, that is a finding.

## 2. Start the previews

```bash
node $S/preview.mjs --pr <n>      # after: the PR head, in a worktree .worktrees/verify-<sha7> on branch verify/<sha7>
node $S/preview.mjs --main        # before: current origin/main, the same way
node $S/preview.mjs --ref <sha>   # any other commit, the same way (for example a PR's old base)
```

Each prints `{id, url, head}`. Both are production builds of a clean commit with a two-hour lease. The commands come
from the worktree's `.preview.json` (or `--config <file>`); there is no built-in default
(not added yet: Studio runs two processes (web and API) and a preview gets one PORT, so it first needs one entry point that serves web on PORT and the API on a derived port; until then run `bun run dev`).
`preview.mjs` builds the preview env from the main checkout's `.env.local` and lays the worktree's own `.env.local`
over it. It only reads the worktree's file and never creates, edits or deletes it. It writes the composed env to a
mode 0600 config outside the repository (under the git common dir, `studio-evidence/`), prints no value, and refuses
to start when the composed `DATABASE_URL` is not a local Postgres (`localhost`, `127.0.0.1`, `::1`, or a host listed
in `STUDIO_DEV_DB_HOSTS`).

Each preview gets its own throwaway local Postgres, created, migrated and seeded by the preview's `setup` step and
removed by its idempotent `teardown` (`bun run db:up && bun run db:migrate && bun run db:seed`). Never point a
preview or a check at production or at anyone else's database. Never print credentials. Media storage for the
preview is local or a disposable bucket prefix, never the production bucket
(`MEDIA_DIR` (default `apps/api/.media`, gitignored); point it under `PREVIEW_DATA_DIR`).

The supervisor runs a limited number of previews at a time. Stop your own old previews first
(`portless preview down <id>`). Stop another agent's preview only when its PR is merged or closed, and say so in
your report.

## 3. App proof

Every review of a diff that changes app code carries your own proof of the real app, not only a code read. List the
surfaces the diff changes: each changed route, and at least one route that renders each other changed component or
server function (tests, docs, tooling and agent instructions excluded). A diff of only tooling, docs, tests or agent
instructions needs no app proof; say "No app proof needed" in the Proof section and go on.
(not built.)

For each surface, sign in as the seed persona that reaches it, reach it on the head preview the way a user would
(navigation, then the state), and capture it:

```bash
mkdir -p "$E/proof/<surface>"
agent-browser --session <task>-verify set viewport 390 900 && agent-browser --session <task>-verify open <url> && \
  agent-browser --session <task>-verify wait --load networkidle && \
  agent-browser --session <task>-verify screenshot "$E/proof/<surface>/<state>-390.png"
agent-browser --session <task>-verify set viewport 1440 900 && agent-browser --session <task>-verify open <url> && \
  agent-browser --session <task>-verify wait --load networkidle && \
  agent-browser --session <task>-verify screenshot "$E/proof/<surface>/<state>-1440.png"
```

Take viewport shots, not `--full`. Check each PNG is exactly 390 or 1440 px wide. Scroll and shoot again for more of
a long page. When a flow shows the change better (scrubbing a timeline, trimming a clip, an upload progressing), one
recording (`agent-browser --session <task>-verify record start "$E/proof/<surface>/<flow>.webm"`) stands for both
widths.

Write the Proof table yourself: one row per surface with how users reach it, what proves it and links to its 390 and
1440 px shots or recording. Never approve while a changed surface has no proof.

## 4. UI changes

A UI change touches anything a person sees: route components, styles, design tokens or copy. Write a temporary flow
in `$E/flow.mjs` that exercises the changed behavior as a person would:

```js
export default async ({ page, side, engine, width, path }) => [
  { check: "trim handles update the clip duration", pass: (await page.getByText(/0:42/).count()) > 0 },
];
```

Return `[]` for paths the flow does not cover. Then capture before and after:

```bash
timeout 900 node $S/capture.mjs --before <main url> --after <branch url> --paths /,/library --flow "$E/flow.mjs" --out "$E"
```

It runs headless Chromium and WebKit at 390 and 1440 px. For each page it records the HTTP status, page and console
errors, a full-page screenshot per side, an axe WCAG 2.2 AA scan and the pixel difference into
`$E/ui-results.json`. The flow runs on both sides with a video. A shot fails on a non-200 status, a page or console
error, an axe violation that main does not have, or a failed flow check on the branch. Pass `--app-dir <dir>` when
the dev dependencies live in a sub-package of the worktree.

Measure end-to-end time for every changed read and write on the production preview, from the user action until its
confirmed result. Simple actions must finish in under 1 second. Long-running work (upload, transcode, transcription,
clip render, publish) must acknowledge within 1 second and then show honest progress; time the acknowledgement and
the job separately. Do not time a head that already has blocking behavior findings. Say what else shared the machine.
Keep the measurements in `$E`. Record whether writes update the UI optimistically (TanStack Query mutations) and roll
back clearly on failure, and whether job progress survives a page reload. Count requests for main actions and inspect
them for needless refetches, invalidations or polling. Keep request logs in `$E` and summarize them in the
Experience section. Reports and analytics may exceed the time budget only when the PR names that approved category
and explains the slower action.

Then check the changed behavior by hand with agent-browser on the branch: open the pages, use the controls (player,
timeline, trim handles, caption editor, publish dialog), read `errors`, and take screenshots of states the flow does
not reach. When a flow matters more than a still image (an overlay, focus order, a transition, playback, a
multi-step form), record a short video of it on the branch preview:

```bash
agent-browser --session <task>-verify record start "$E/videos/<flow>-after.webm"
# ... the steps ...
agent-browser --session <task>-verify record stop
```

Keep each video under 30 seconds. `publish.mjs` adds every video in `$E` to the evidence page.

The script cannot judge quality. Open every after screenshot and compare it with the before screenshot. Check focus
states, keyboard control of the player and timeline, and the phone width with the `better-*` skills. A visual problem
is a failure even when the script passes. A pixel difference on a PR that claims no visual change is a failure.

### Design match

A UI diff is a gate on the design, scored by you. For each surface you prove in step 3, put the built screen at 390
and 1440 px next to its reference and score it. Only the reviewer scores: the author's own scores, notes or images do
not count, and you never copy them.

Pick the reference in this order and name it in the scores file:

1. The matching section of the design prototype (none yet): a
   `data-page` section. Compare the same state: a list against the prototype's list, an empty state against an empty
   state where the prototype has one, and judge the design language, not the seed's data.
2. When the prototype has no such screen, the approved references for it (a link or path the task or the product
   owner approved): `"reference": { "approved": "<link or path>" }`.
3. With neither, the prototype's foundations or components section, named as such in the reasons.

Score each of the five dimensions from 0 to 10, with one line of reason that names what you saw:

| Dimension | What it judges |
|---|---|
| hierarchy | What reads first, second and third; the primary action; the grouping and order of the sections. |
| spacing | Gutters, gaps, padding, alignment and density against the design's rhythm. |
| color | Surfaces, ink, accents, status colors and contrast, all from the design tokens. |
| type | Font family, size, weight, line height and wrapping of titles, body, labels, timecodes and numbers. |
| copy | The words: titles, labels, buttons, empty and error text, voice, against the design and the requirement. |

The pass bar is 8.5 on every dimension at both widths. Any score below 8.5 fails the review: request changes and
name the defect from its reason. A score of 8.5 or more still needs its reason.

Capture the built screen as step 3 does, then let the helper capture the reference and compose the side by side,
built on the left and reference on the right:

```bash
timeout 300 node $S/design-match.mjs --surface <surface> --out "$E" \
  --built-390 "$E/proof/<surface>/<state>-390.png" --built-1440 "$E/proof/<surface>/<state>-1440.png" \
  --prototype <prototype html> --section <data-page> [--responsive] [--reference-390 <png>]
# approved references instead of the prototype:
#   --approved <link or path> --reference-390 <png> --reference-1440 <png>
```

It opens the prototype from the head checkout at `#/<section>`, checks a `[data-page="<section>"]` element exists,
and captures it. Without `--responsive` the prototype is treated as desktop-only: its 1440 px capture is the 390 px
reference too (the image says so), so judge whether the phone build keeps the section's hierarchy, color, type and
copy in a sound phone layout. Pass `--reference-390` when a phone design exists.

The evidence for each surface, in one folder:

```text
$E/design-match/<surface>/scores.json   the reference and the five scores and reasons per width
$E/design-match/<surface>/390.png       built and reference side by side, at least 780 px wide
$E/design-match/<surface>/1440.png      built and reference side by side, at least 2880 px wide
```

The helper writes a `scores.json` with empty scores. Fill in every score and reason:

```json
{
  "reference": { "prototype": "<prototype html>", "section": "library" },
  "widths": {
    "390": { "hierarchy": { "score": 9, "reason": "..." }, "spacing": { "score": 9, "reason": "..." },
             "color": { "score": 9.5, "reason": "..." }, "type": { "score": 8.5, "reason": "..." },
             "copy": { "score": 9.5, "reason": "..." } },
    "1440": { "...": "the same five dimensions" }
  }
}
```

Check by hand until a checker exists (not built): every proved surface has a
scores file with both widths and all five dimensions, every score is 0-10 and at least 8.5, every reason is
non-empty, and both side-by-side PNGs exist and are wide enough. Paste a Design match table into the report. A diff
that changes no UI needs none of this.

## 5. Backend changes

A backend change touches TanStack Start server functions or server routes, loaders, the database schema or
migrations, background jobs and workers, storage, or a command. Write a temporary probe in `$E/probe.ts` (run it
with `bun "$E/probe.ts"`). It calls the real server functions and routes on the preview URL and reads the preview's
throwaway local Postgres. Check every business rule and every refusal the task names: the allowed result, each
denied actor or input, and what the database holds afterwards.

For the video pipeline, check what applies to the diff:

- **Jobs reach a terminal state.** Each upload, transcode, transcript, clip render and publish job ends `succeeded`
  or `failed` with a reason, never stuck `running`; progress only moves forward.
- **Idempotent on retry.** Re-run or re-enqueue a job (and kill its worker mid-run where you can): it converges to
  the same rows and the same output files, with no duplicate clips, transcripts or published posts
  (`principle-make-operations-idempotent`).
- **Refusals.** Unsupported or corrupt media, an oversized file, a clip range outside the source, a publish without
  a connected account, and another workspace's media are each refused with the product's own error.
- **Rows and files agree.** Each row that names a file (source, rendition, caption track, clip) points at a file that
  exists, and deleting a source handles its derived files as the spec says.

Media fixtures must be short synthetic clips (for example generated with `ffmpeg -f lavfi -i testsrc=...` and a sine
tone) or licensed test clips. Never use real sermon or congregation footage, or real people's voices or faces.
Publishing to external platforms (YouTube, social networks, podcast hosts) must target sandbox or test accounts only
(none yet; `youtube_upload` fails until it is wired to a sandbox channel); never publish to a real channel.

Write `$E/backend-results.json` in this shape and keep the output:

```json
{ "after": { "url": "<branch url>", "head": "<40-char sha>" }, "verdict": "pass",
  "checks": [{ "check": "re-enqueued transcode makes no second rendition", "pass": true, "detail": "1 row, same hash" }] }
```

```bash
bun "$E/probe.ts" <args> 2>&1 | tee "$E/probe.log"
```

A change with both parts gets both. A tooling-only change gets its commands rerun as the probe.

A change that adds or changes a job or media state machine (a `status`, `state` or `stage` column with four or more
values) also proves the machine: list each state and transition, and show at least one probe or test run reaching
every transition, including failure and retry. Put the list in `$E/<machine>-coverage.txt` and a Machines table in
the report (not built).

## 6. Publish

```bash
STUDIO_EVIDENCE_BUCKET=<evidence bucket> STUDIO_PROTECTED_BUCKETS=<app bucket>,<app dev bucket> \
  node $S/publish.mjs "$E" --task <task>
```

It writes `index.html` (before and after side by side, videos, checks, then one section per folder with every image
inline and other files as links) and uploads the folder to the evidence bucket under a random 128-bit prefix
(`studio-evidence/<task>/<prefix>/`). Objects are public-read and the bucket must refuse listing, so only the link
opens them. It prints the index link. Bucket names: not set up yet.

`publish.mjs` reads its credentials only from the evidence env file: `~/.config/everyfield-studio/evidence.env`, or
the path in `STUDIO_EVIDENCE_ENV`. The file is outside the repository, mode 600, and holds `AWS_ACCESS_KEY_ID`,
`AWS_SECRET_ACCESS_KEY`, `AWS_ENDPOINT_URL_S3` and `AWS_REGION` for an evidence-only key: the Editor role on the
evidence bucket only, default permissions disabled, so it cannot list or write the app's media buckets.
`publish.mjs` ignores `AWS_*` in the shell and never opens `.env.prod*`: it refuses any env file whose path or
symlink resolves to one. Before any upload or delete it lists each bucket in `STUDIO_PROTECTED_BUCKETS` with the key
and refuses unless every one returns 403. Run it as `$S/publish.mjs` from a checkout of this repo. It refuses a copy
or an uncommitted edit, so commit a change to it first. To create the file on a new machine, sign in to the Tigris CLI
(see the `tigris` skill) and run this. It writes the secret to the file and prints nothing:

```bash
umask 077; mkdir -p ~/.config/everyfield-studio
tigris access-keys create <evidence-upload-key-name> --bucket <evidence bucket> --role Editor \
  --default-permissions disable --env ~/.config/everyfield-studio/evidence.env --for aws >/dev/null
```

Use the task ID as `<task>`, so its evidence can be deleted together.

Everything you publish is public to anyone with the link. Upload only synthetic data and synthetic media. Never
upload:

- credentials, tokens, API keys, cookies, signed media URLs or connection strings;
- real personal data (names, emails, faces, voices or messages of real people), including real sermon footage;
- anything read from the production database, production media storage or a real publishing account.

Before you publish, open every screenshot and video and read every log and JSON file in `$E`. Remove or redact
anything in the list above, then capture again if a screenshot shows it. `publish.mjs` refuses a text file that
contains a value from the evidence env file, the dev env files (`.env.local`, `.env.development.local`) or a
connection string with a password. It cannot read images or video, so the visual check is yours.

To delete evidence, run from any checkout of this repo (with the same `STUDIO_*` variables):

```bash
node $S/publish.mjs --delete <task>             # every upload for that task
node $S/publish.mjs --delete <task>/<prefix>    # one upload, the 32-hex part of its link
```

The `prefix` value in `$E/published.json` also works as it is:
`node $S/publish.mjs --delete "$(node -p "require('$E/published.json').prefix")"`.
The command prints how many objects it deleted. Then check that the old index link returns 404:
`curl -s -o /dev/null -w '%{http_code}\n' <index link>`.

## 7. Report

Write `$E/report.md` in this shape. Name what you did not check.

Start with the Ask coverage table, before any criterion or check table. Read the verbatim ask in your brief and list
every deliverable it names: routes, pages, sections, screens, jobs, commands, files and similar named outputs. One
row for each. A deliverable is `delivered` (you saw it work), `deferred <task-id>` (a follow-up task filed for it) or
`missing`. A `missing` row is a blocking finding: request changes.

```markdown
## Verification of <task> at <sha7>

**Verdict:** approved | changes requested
**Evidence:** <index link>

## Ask coverage

| Deliverable in the verbatim ask | Status |
|---|---|
| <route, page, section, screen, job, command or file> | delivered / deferred <task-id> / missing |

## Proof

<One row per changed surface with how users reach it, what proves it and links to its 390 and 1440 px screenshots or
recording. For a tooling-only review: "No app proof needed". For a diff touching a job or media state machine: the
Machines table, linking each `<machine>-coverage.txt`.>

## Design match

<One row per surface and width with the reference, the hierarchy, spacing, color, type and copy scores with their
reasons, and links to the side-by-side images. Pass bar: 8.5 on every score; any lower score means changes requested.
For a diff with no UI change: "Not a UI change".>

## Checks

| Check | How | Result |
|---|---|---|
| <behavior from the task> | <flow, probe or command> | pass / fails: <what you saw> |

**UI:** Chromium and WebKit, 390 and 1440 px, before main <sha7>, after <sha7>. <What you saw.>
New accessibility violations: none. Present on main too: <list or none>.
**Videos:** <link to each flow video on the evidence page, or none>.
**Backend:** <probe link>, <n>/<n> checks pass. <Rules, refusals, job terminal states and retries covered.>
**Media fixtures:** <synthetic or licensed clips used>.
**Not checked:** <list or none>.

## Code quality

**Principles checked:** laziness-protocol, minimize-reader-load, subtract-before-you-add,
test-behavior-not-implementation, make-operations-idempotent, <other applicable principles>.
**Patterns checked:** none yet; follow the layout in the root `README.md`.
**Simplifications:** <concrete changes needed, or why none are needed>.
**Quality verdict:** approved | changes_requested.

## Experience

| Changed read or write | End-to-end time | Optimistic update and rollback | Requests |
|---|---|---|---|
| <action> | <milliseconds on production preview; for jobs, ack time and job time> | <observed behavior or not applicable> | <count and purpose> |

**Experience verdict:** approved | changes_requested. <Needless refetch, invalidation or polling fails.>
**Budget:** met | exceeded | not_applicable. <For non-UI work explain why this does not apply.>
**Exception:** <reports or analytics, slower action and reason; otherwise none>.
```

Read the diff against those principles. Needless layers, copied patterns or dead code require changes even when
behavior passes. A timing exception covers only reports and analytics: name the action and the reason in the
report. It never waives failed smoothness or code quality.

Record the review once, with the verdict (approved or changes requested) and `$E/report.md` attached, in the task
tracker (not set up yet; ask the owner where tasks and proofs are recorded). Then close your verification step there as
passed when you approved, or failed with cause "change requested" when you asked for changes. A new head needs a
new verification.

## 8. Clean up

```bash
agent-browser --session <task>-verify close
portless preview down <id> --remove-worktree    # both previews and their verify worktrees
```

Confirm each preview's throwaway Postgres and local media storage were removed by its teardown, and that no job
worker you started is still running. The `verify/<sha7>` branch stays after its worktree is gone. Delete it with
`git branch -D verify/<sha7>`.
