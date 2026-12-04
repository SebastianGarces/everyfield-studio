---
name: verify
description: Run local checks and independently verify the actual task behavior at the exact branch head (TanStack Start app, Bun, local Postgres, media job pipeline).
---

# Verify

Read the task brief and the selected requirements and acceptance cases. Follow detail links as needed.
Name the scope you actually verify. One part of a split task does not complete the whole task.

Record current main and the commit you verified. Local checks do not replace green CI or independent real
verification of the running app.

## Commands

Keep this table the only place these commands are listed:

| Check | Command |
|---|---|
| Install | `bun install --frozen-lockfile` |
| Format, lint, typecheck (fast, changed files only) | `bun run typecheck` (no lint or format tooling yet) |
| Unit and integration tests | `bun test` (focused: `bun test <files or pattern>`) |
| Full local check | `bun run db:up && bun run check` (typecheck, `STUDIO_REQUIRE_DB=1 bun test`, production build) |
| Database up / migrate / seed | `bun run db:up`, `bun run db:migrate`, `bun run db:seed` (down: `bun run db:down`) |
| Dev server | `bun run dev` (API + job worker on :3001, web on :3000 proxying `/api` and `/media`; `dev:api` / `dev:web` for one) |
| Production build and start | `bun run build`, then `bun run start` |
| Standalone job worker (extra capacity; `dev` and `start` already run one) | `bun run worker` |

While you work, run only focused tests for the files you change (`bun test <files>`). Before handing off, run the full
check. If the full check runs everything when in doubt, let it.

## Database

Studio uses a local Postgres. Database tests run against a **throwaway** database for this worktree: created,
migrated by the head's own migrations, seeded, and dropped when the run ends. Never point a check at the shared
development database you use by hand, and never at production.

- Never start a database container by hand when a repo command exists for it (`bun run db:up` / `bun run db:down`); a hand-started container leaks and collides with other worktrees.
- Each worktree gets its own database name or port, so parallel agents do not share rows.
- A test controls time through the rows it seeds, not by sleeping (see `test-standard`).

## Media and jobs

Most Studio behavior runs through background jobs: upload → transcode → transcript → clip render → publish. A check
of a job-backed feature is not done until you have seen the job reach its terminal state:

- Use the short synthetic or licensed test clips in the fixtures folder
  (none committed: tests generate clips with ffmpeg `lavfi` (`testsrc2` + `sine`) into a temp dir, see `apps/api/test/pipeline.integration.test.ts`), never real recordings of real people.
- Run the worker against the throwaway database and local media storage (`MEDIA_DIR`, default `apps/api/.media`; tests use a temp dir). Check the job row's final state, the produced artifact (a playable rendition, a
  transcript with timestamps, a clip with the requested in/out points), and that a retry of the same job is
  idempotent (no duplicate clip or second publish).
- `ffmpeg`/`ffprobe` read a produced file directly: duration, codec, resolution and audio track are evidence; a job
  row saying `done` is not.
- Publishing targets external platforms. Verify against a sandbox or test account, or a local fake of the platform
  API, never a real channel. `apps/api/test/publish.integration.test.ts` runs YouTube OAuth and the resumable upload against a local fake of Google; the podcast feed is checked against Apple's rules in `apps/api/test/podcast-feed-rules.ts`; clips are local files.

## Fast checks before push

Format, lint and typecheck fail fast on your own machine. Once a pre-push hook exists
(none yet), it should run the fast check on the files changed since
the merge base with `origin/main`, need no database, and print the exact fix command. When a branch changes a code
file named in a `.agents/skills/formal-*/map.json` without changing that map or its model folder, follow
[maintain-formal-verification](../maintain-formal-verification/SKILL.md); a branch commit with the trailer
`Formal-model: unchanged` passes that step.

## Independent verification

Independent verification of a PR uses [verify-preview](../verify-preview/SKILL.md): a fresh verifier session runs the
exact PR head on its own preview, publishes the evidence and records its review in the task tracker
(not set up yet; ask the owner where tasks and proofs are recorded). Tooling tests establish tooling behavior only.

## Acceptance cases

At task start, write or repair the acceptance cases the task owns before building. Actions take real domain inputs
(a sermon upload, a clip range, a publish target); expected results stay outside them. Every owned requirement needs
an owned passing case before closure. Use `AC:<case-id>` in passing test names or annotations. Where the cases live
and how they are checked: `AC:<case-id>` in `bun test` names next to the code (`**/*.test.ts`, `apps/api/test/`); run `bun test -t 'AC:'`.
Regression tests follow `test-standard`; broad current verification stays outside the repository.
