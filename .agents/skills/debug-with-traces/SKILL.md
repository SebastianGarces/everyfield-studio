---
name: debug-with-traces
description: "Apply when a check fails or the app misbehaves. Reproduce on the task's own stack, then read the request's or job's trace, logs and browser capture before you change code. Fix the root cause."
---

# Debug with traces

Work from evidence, not guesses. Every task has its own preview, database and worker, so what you see is yours.

1. **Reproduce.** Run the failing check alone (`bun test <file> -t "<name>"`), or drive the flow in a browser on the
   task's preview URL (`portless preview status --json`). Note the request ID from the response header or the
   failing test output; for a background job, note the job ID and its state.
2. **Read the request.** Read this worktree's server logs (`portless preview logs <id>`, or
   the terminal running `bun run dev` (API + web) or `bun run start`). Start with the first line that errors or takes too long.
3. **Read the job.** For upload, transcode, transcript, clip or publish problems, read the job's row (state, attempts,
   last error) in the task's throwaway Postgres and the worker's log (`bun run worker` stdout, one JSON line per event). For a media fault, run `ffprobe` on the input and on the produced file before reading code: a wrong
   duration, codec, frame rate or missing audio track usually names the cause.
4. **Read the browser.** Use agent-browser's `errors` and `console`, or open a Playwright `trace.zip` from a check
   run with `bunx playwright show-trace <file>`.
5. **Find the cause.** Ask why until you reach the first wrong value. Apply `principle-fix-root-causes`: no guard,
   retry or swallowed error that hides the symptom. A job that "fixes itself" on retry still has a root cause.
6. **Prove the fix.** Add a `BUG-` or `AC:` test if the gap could return (see `test-standard`), then rerun the check
   that failed.

Keep raw output out of your context. Read summaries first and open one trace, log or media probe at a time.
No trace reader exists yet (not built; read the `processing_jobs` row and the worker's JSON log lines). Read the logs instead, and say so in
your report.
