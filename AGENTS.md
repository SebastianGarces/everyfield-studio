# Everyfield Studio: agent guide

Everyfield Studio turns a church's raw sermon recording into published media: an auto-edited master with optional
opening and closing bumpers, a YouTube upload, a podcast RSS item, and downloadable 9:16 vertical Reels.
MVP live demo: **Sunday, December 6, 2026**.

## Repo map

| Path | What it is |
|---|---|
| `apps/web` | TanStack Start + Router + Query, React 19, Tailwind v4. File routes in `src/routes`, server functions and API access in `src/lib` |
| `apps/api` | Bun HTTP API (`src/app.ts` router, `src/routes/*`) and the job worker (`src/worker.ts`, `src/jobs/*`) |
| `apps/api/src/jobs` | Postgres-backed queue (`queue.ts`: idempotent enqueue, `FOR UPDATE SKIP LOCKED` claim, retry with backoff) and one handler per job kind |
| `apps/api/src/media` | Local media storage (`MEDIA_DIR`, streamed writes), HTTP Range serving, ffmpeg/ffprobe argument builders |
| `apps/api/src/edit` | Auto-edit logic: speech/music/silence analysis, sermon boundary detection, pause plan, local transcriber adapter |
| `apps/site` | The public site for studio.everyfield.app (`/`, `/privacy`, `/terms`): static HTML, no API or database, deployed to Vercel (`apps/site/vercel.json`) |
| `packages/public-pages` | The copy for those pages (`copy/*.md`, the one source) and the components that render it, shared by `apps/site` and the editor's /privacy and /terms |
| `packages/db` | Drizzle schema (`src/schema.ts`), migrations (`drizzle/`), seed, `createTestDatabase()` for tests |
| `packages/shared` | Domain enums, job state machine, Zod wire contracts shared by API and web |
| `.agents/skills` | Project skills (`.claude/skills` is a symlink to it) |

## Commands

The command list lives in one place: the table in [`.agents/skills/verify/SKILL.md`](.agents/skills/verify/SKILL.md).
The short version: `bun install`, `bun run db:up`, `bun run db:migrate`, `bun run dev`, `bun run check`.

## Rules

- Never push to `main`, force-push, arm auto-merge, deploy to production, read secrets or `.env`, or spend money.
  Work on a branch.
- Schema changes go through `packages/db/src/schema.ts`, then `bun run db:generate` (commit the SQL in
  `packages/db/drizzle/`), then `bun run db:migrate`. `db:push` is only for local prototyping.
- Don't start another checkout against the shared development database; give it its own (`verify` skill). YouTube
  tokens there are encrypted with `~/.config/everyfield-studio/token.key`: back that file up with every database
  backup (README, "YouTube tokens are encrypted"), and never copy it into the repository.
- Domain enums are defined once in `packages/shared/src/domain.ts`. The DB enums are built from them; never
  duplicate them.
- Jobs must be idempotent: enqueue with a meaningful `idempotencyKey`, and make a handler safe to run twice.
- Tests and fixtures use synthetic media (ffmpeg `lavfi`), never real sermon or congregation footage. Publishing
  targets sandboxes only.
- Packages install only if they were published at least 7 days ago (`bunfig.toml`, `minimumReleaseAge`). Don't
  bypass this.

## Roles and skills

Load the skill that matches the work before starting it.

| When you are… | Use |
|---|---|
| Running local checks or verifying your own change at the branch head | `verify` |
| Independently verifying a PR on its own preview (browser, axe, design match) | `verify-preview` |
| Starting, reviewing or cleaning up a local preview | `portless-preview` |
| Writing or keeping regression tests | `test-standard` |
| Debugging a failure from logs, job rows or traces | `debug-with-traces` |
| Making or recording a product or technical decision | `decisions` |
| Writing the PR body | `pr` |
| Touching roles, memberships or access checks | `formal-permissions` |
| Changing a file named in a `formal-*/map.json` | `maintain-formal-verification` |
| Creating a new formal model for a subsystem | `create-formal-verification-skill` |
| Building or reviewing UI | `better-ui`, `better-layout`, `better-typography`, `better-colors`, `better-accessibility`; then `beautiful-ui-check`. The dark theme and its tokens: `design/redesign.md` |
| A holistic interface review (when asked) | `better-interface` |
| Choosing a frontend library | `pick-ui-library` |
| Animating, or reviewing motion (Emil Kowalski's skills, vendored: `.agents/skills/EMIL-SKILLS.md`) | `emil-design-eng`, `animate`, `choreograph`, `gestures`, `review-animations`, `animation-performance` |
| Exploring several directions for one piece of UI | `prototype` |
| Stress-testing a screen with worst-case data, or fixing layout shift | `break-ui`, `fix-layout-shift` |
| React or TanStack performance work | `vercel-react-best-practices` |
| Writing user-facing copy | `better-writing` |
| Public legal or privacy text | `policy-writing` |
| Driving a browser | `agent-browser` |

## Principles

Each is a skill named `principle-<name>`. Apply the ones that fit the moment; `principle-prove-it-works` applies
before every "done".

attack-the-premise · boundary-discipline · build-the-lever · encode-lessons-in-structure · exhaust-the-design-space ·
experience-first · explain-the-number · fix-root-causes · foundational-thinking · guard-the-context-window ·
laziness-protocol · make-operations-idempotent · migrate-callers-then-delete-legacy-apis · minimize-reader-load ·
model-the-domain · never-block-on-the-human · outcome-oriented-execution · prove-it-works ·
redesign-from-first-principles · separate-before-serializing-shared-state · sequence-verifiable-units ·
subtract-before-you-add · test-behavior-not-implementation · type-system-discipline
