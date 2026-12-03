---
name: test-standard
description: "Apply before writing, keeping or deleting a test. Keep few behavior-focused regression tests (bun test, real local Postgres, synthetic media fixtures); use broad proof outside the repository."
---

# Test standard

Verification proves the current result broadly: run the app, inspect browser captures, job logs and produced media,
and use throwaway scripts. Keep that proof outside the repository (the task evidence folder). A regression test stays
in the repository only when a silent break would cost us. Suite size is not evidence.

Tests run with `bun test`. Paths below were filled in when the repo was scaffolded; when you decide a path marked "none yet", record
it here once.

## Keep a test when it protects

1. Acceptance behavior from the selected requirements and their cases
   (`AC:<case-id>` in `bun test` names next to the code (`**/*.test.ts`, `apps/api/test/`); no separate case files yet). Mark literal case IDs in names or annotations with
   `AC:<case-id>`, for example `AC:CLIP-CASE-001 AC:CLIP-CASE-002 trimming a clip keeps the transcript in sync`.
   One passing test may cover several case IDs.
2. An invariant the type system cannot enforce: tenancy and privacy (an organization never reads another's sermons,
   clips or transcripts), transaction races, job idempotency (a retried transcode, render or publish never produces a
   duplicate), state-machine transitions of a job or a publish, counts, timecode and frame math (in/out points,
   frame rates, drop-frame, caption offsets), or date and time-zone math for scheduled publishing. Name it
   `INV-<area>: ...`, for example `INV-tenancy: member cannot read another organization's clips`.
3. An escaped bug. Name it `BUG-<short-sha or PR>: ...`. Reproduce the failure first, then fix it.
4. The performance budget, once one exists (none yet). Prefer one
   shared census that counts the statements each named write and page read sends against real Postgres and fails on
   a missing budget, an over-budget run or an N+1, over a per-file count. Write a per-file count only for what the
   census cannot see, and assert the exact number.

Prefer an added row or assertion in an existing test over another test. Use table-driven tests for
combinatorial behavior (codecs × resolutions, roles × actions). Count case IDs covered per test, never require one
test per case.

## Assert behavior

Call the public operation as its users do and assert the exact observable result. Follow
`principle-test-behavior-not-implementation`. A test that passes when imports return `undefined` or a
wrong value earns no place. Do not restate types, schemas, constants or source shape; mock our own
modules; snapshot markup; test an already-covered private helper; or write tests solely for counts.

A denied-access test belongs only to a criterion with an access or privacy rule. A failure test
belongs only where the product defines a specific refusal, such as a named error, a user-visible
message (an unsupported upload format, a clip longer than the target platform allows) or a partial result.
Generic input validation gets no regression test.

## Pick the layer

- Use integration tests against a real, throwaway local Postgres (see `verify`), through the public operation: the
  TanStack Start server function, the route handler, or the domain function they call.
- A DB test seeds through one shared fixture (`packages/db/src/testing.ts` (`createTestDatabase()`)) that gives the
  migrated schema, an organization and its owner, admin and member actors with live sessions, and helpers to read
  `ok` and `refused` results. Do not write your own organization insert or result helpers, unless creating the
  organization is the behavior under test.
- A DB test never sleeps, polls the clock or asserts on wall-clock time: no `setTimeout` delay or watchdog, `sleep`,
  `pg_sleep` stall, clock polling loop or `Date.now()`/`performance.now()` deadline. Control time through the row
  (`scheduled_at`, `expires_at`, `created_at`, a job's `run_after`) and compare with times the test set or read back
  from the database, such as the transaction's `now()`. A race test holds a real lock and waits for the rival by
  polling Postgres lock state, through one shared helper. `Date.now()` may only place seeded rows days away from any
  boundary. Once a guard test exists that enforces this on every integration test file, any exemption needs the
  owner's agreement and an entry in its exempt list, with its reason.
- Job pipeline tests drive the real job handler (transcode, transcript, clip render, publish) on a short synthetic
  media fixture (none committed: tests generate clips with ffmpeg `lavfi` (`testsrc2` + `sine`) into a temp dir, see `apps/api/test/pipeline.integration.test.ts`) and assert what a user can observe: the job's
  terminal state, the produced file's duration, codec and dimensions read with `ffprobe`, and the rows written.
  Run the handler directly; do not wait on a scheduler. Keep fixtures a few seconds long and committed only when
  they are synthetic or licensed for that use.
- Use browser tests only for critical flows: sign-in, upload a sermon to a ready transcript, cut and export one clip,
  and publish to a sandbox target. Prove other UI behavior broadly now; protect its domain behavior with integration
  tests.
- Use contract tests only when something outside our code consumes or produces the shape: a publishing platform's
  API, a transcription provider's response, a webhook. Round trip the external boundary with recorded fixtures.
- Model-backed features (transcription, clip suggestions, titles and descriptions) ship with evals on recorded
  fixtures and a scored rubric (none yet; no model-backed features exist); CI replays recordings with no paid call.
- Workflow tooling tests use disposable repositories and fake external providers; they establish
  tooling behavior only. Mock providers we cannot run locally; prefer local fakes.

## Review the suite

Test names start with `AC:`, `INV-` or `BUG-`, or use case annotations alongside an invariant/bug name.
Every owned acceptance case with real behavior must appear in at least one passing test name or
annotation. A case that only restates a type, schema or constant needs no test. Reports use the exact
`AC:<case-id>` marker. Duplicate coverage is flagged for verifier review; keep another test only
when it protects a distinct costly failure. Fix or delete flaky tests; retries do not prove a pass.
Explain deletion of useless tests in the PR body.
