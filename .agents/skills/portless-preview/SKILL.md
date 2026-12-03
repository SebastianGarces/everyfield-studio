---
name: portless-preview
description: Create, review, and clean up local development or production previews of Git worktrees using the managed Portless CLI. Use for local preview URLs, preview handoffs, leases, and explicit worktree cleanup.
---

# Managed local previews

Use `portless preview --help` to check the installed CLI. This extension requires the local Portless fork and Node 24+; the upstream npm package does not include these commands.

## Configure and start

Read the project's `.preview.json`. Commands are argv arrays, not shell strings. The app must listen on the supplied `PORT`; bind to `127.0.0.1`. For Everyfield Studio (TanStack Start on Bun) the shape is below; the script names come from the root `package.json`. The repo has no `.preview.json` yet; see the note under the example:

```json
{
  "install": ["bun", "install", "--frozen-lockfile"],
  "dev": ["bun", "run", "dev"],
  "build": ["bun", "run", "build"],
  "start": ["bun", "run", "start"],
  "setup": ["<not built yet: create, migrate and seed a throwaway Postgres named after PREVIEW_ID>"],
  "teardown": ["<not built yet: drop that database and the preview's media folder>"],
  "env": {},
  "timeoutSeconds": 300
}
```

Not added yet because Studio runs two processes: the web app (`WEB_PORT`, default 3000) and the Bun API
(`API_PORT`, default 3001; the web app reaches it through `API_URL`). A preview supplies one `PORT`, so a
`.preview.json` first needs one entry point that serves web on `PORT` and the API on a port derived from it. For
`setup`, reuse `createTestDatabase()` in `packages/db/src/testing.ts` and run `bun run db:seed` with `DATABASE_URL`
pointed at it. Until then, run `bun run dev`.

Make sure the dev and start scripts honour `PORT` and bind `127.0.0.1`. Application databases, media storage, the job worker and email or publishing services need their own disposable configuration: a throwaway local Postgres per preview, a media folder under `PREVIEW_DATA_DIR`, and a fake or sandbox for every external publishing platform. Optional `setup` requires idempotent `teardown`; both receive `PREVIEW_ID` and `PREVIEW_DATA_DIR`. The SQLite registry does not isolate application data. Development frameworks may load the worktree's `.env` files.

```bash
portless preview up --project /absolute/worktree --mode development --json
portless preview up --project /absolute/worktree --mode production --json
```

Development serves live worktree edits with framework hot reload. Production requires a clean committed worktree and builds an owned snapshot. Use production for proof tied to a commit. Never share `node_modules` through worktree symlinks. After committing development edits, recreate that preview to update its recorded SHA.

The default proxy uses HTTPS on port 1355. Trust its CA explicitly with `portless preview trust` when authorized. For disposable HTTP testing set `PORTLESS_PREVIEW_HTTP=1` before starting the supervisor. These URLs are local to this computer. Use `--config /absolute/file.json` for private project configuration.

## Review and handoff

Capture the returned ID, URL, head SHA and mode. Verify the actual change through the returned URL; readiness alone is not acceptance evidence. For UI work use a browser and exercise the changed behavior. To verify hot reload, keep the page open while editing; a later HTTP request only proves recompilation.

When handing off to another agent, include the absolute worktree, preview IDs and URLs, commit, acceptance criteria, evidence location, and any custom `PORTLESS_PREVIEW_DIR`, `PORTLESS_PREVIEW_PORT` or `PORTLESS_PREVIEW_HTTP` values. Those values identify the same supervisor. Delegate review only when delegation is authorized. State whether cleanup and worktree removal are authorized, and whether other agents still need the worktree.

Leases default to one hour. Use `renew ID --ttl 7200` for longer review. `renew ID --pin` prevents expiry until unpinned; prefer a bounded lease for unattended work. Inspect failures with `status --json` and `logs ID`. A socket permission error means the client lacks access, not that the supervisor stopped. Use the environment’s permission mechanism for local sockets and process inspection; do not delete the registry or start a second supervisor to bypass it.

## Finish

```bash
portless preview down ID
portless preview down ID --remove-worktree
portless preview gc
portless preview gc --apply
```

Ordinary `down` stops processes and removes owned dependencies/data/snapshots. It preserves the source worktree and borrowed dependencies. Use `--remove-worktree` when the task authorizes removing the source too and all users of that worktree are finished. Stop any other previews of that worktree first. The CLI refuses main, dirty, detached, changed-HEAD and concurrently previewed worktrees. It keeps the Git branch; ignored files disappear with the worktree. Do not bypass a refusal with force deletion.

Confirm the record is terminal, its URL no longer serves the app, and an explicitly removed worktree is absent from disk and `git worktree list`. Successful cleanup reports `removed`; an already-cleaned failed startup may retain `failed` for diagnosis. `cleanup_pending` is incomplete cleanup; inspect its error and retry after fixing the cause. `gc` is a dry run unless passed `--apply`. Shut down a dedicated test supervisor after verification; do not stop unrelated previews.

Worktree cleanup does not revert commits. If a rehearsal requires reverting the change, keep its SHA and revert it on the retained branch after cleanup. Report preview removal and Git reversion separately.

## Nightly run

Studio has no nightly preview run yet (none). When one is
added, follow this shape: a scheduled job (launchd on the Mac, or a scheduled CI workflow) takes one preview slot from
the main checkout when the machine is idle, skips and starts nothing when the machine is loaded or no slot is free,
runs the browser suite in Chromium and WebKit on a seeded production build over its own throwaway Postgres and a short
synthetic media fixture, and appends one JSON line per result or skip to a log outside the repository. Give it
`status`, `install` and `uninstall` subcommands and document them here.
