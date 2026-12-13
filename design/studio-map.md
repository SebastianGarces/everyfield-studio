# Studio today: screens and flows (before the redesign)

Mapped from `apps/web/src` at `1d881f3`. Light theme, one accent (`--color-brand`), every screen a single centred
column of white cards. Three routes.

| Screen / flow | Where | What it does today | Long-running work on it |
|---|---|---|---|
| Sermon list | `routes/index.tsx` | Table: title, preached date, length (edited or raw), status badge. API/DB health pill. Highlights the row just uploaded (`?uploaded=`). | Polls every 10 s; no per-row progress. |
| Upload (single file) | `routes/upload.tsx` | Title, date, Sunday's recording (drop zone or picker), optional opening and closing bumpers, missing-bumper note. Streams each file with XHR progress. | One thin progress bar (`%`, bytes) then "Checking the video…". |
| Upload (multi-file) | `routes/upload.tsx` + `lib/recording.ts` | Several camera files: upload all, `orderUploads` detects the order, `joinUploads` joins them in it straight away (no confirm step), then the sermon is created and its edit starts on its own. | "Putting the files in order…" and "Joining the files…" as a pulsing bar. |
| Sermon page header | `routes/sermons.$sermonId.tsx` | Title, status, dates, raw and edited length, Edit sermon / Edit again from scratch. | — |
| Edit progress | `EditProgress` | Six-step checklist with ○ ◐ ✓ glyphs (`EDIT_STEPS`), retry note, failure. | Extract audio → analyse → detect sermon → shorten pauses → loudness → render. Plain list, pulsing glyph. |
| Edited master | `video[data-testid=master-video]` | One 16:9 player. | — |
| Edit summary | `EditSummary` | Six rows: sermon window and how it was found, pauses, loudness, bumpers, edited length. | — |
| Sermon boundary review ("Nudge") | `Nudge`, `TimeControl`, `Timeline` | Read-only speech/music bar with the sermon outlined; ±1/±5 s buttons and typed times for start and end; "Listen from 3 s before"; the original recording hidden in a `<details>` under the controls; Render with these times. No dragging, original never beside the edit. | Re-render runs the edit job again. |
| Publishing: YouTube | `components/publishing.tsx` `YouTubeCard` | Connect / reconnect, AI-suggested title + description form, publish (Private), published link. | `JobLine`: one pulsing dot and the step label. |
| Publishing: podcast | `PodcastCard` | Feed URL, owner-email warning, publish / republish when stale. | `JobLine`. |
| Clips (vertical 9:16) | `ClipsCard`, `ClipGrid`, `ClipCard` | Make clips (transcribe → pick moments with the AI judge → write copy → render each). Grid of 9:16 players with title, timing, reason, social caption, Download / Edit captions / Trim / Edit post / Copy caption / Remove. Clips from earlier edits collapsed. | `JobLine` for the whole job; each clip shows "Rendering…" on black. |
| Clip trim | `components/clip-trim.tsx` | Live 9:16 preview of the master with the kept crop and the caption that will burn in; canvas timeline (ruler, waveform, words, sentence ticks), drag edges or body, snap to words (Alt frees), scrub, ctrl/pinch zoom, zoom slider, keyboard on handles, boundary words to click, Save and re-render. Opens inline under the grid. | Transcript and waveform load (waveform decode takes seconds) with no placeholder. |
| Caption editor | `CaptionEditor` in `publishing.tsx` | A list of text inputs with timestamps under the clip card. No video frame next to the text. | Save re-renders the clip. |
| Post editor | `PostEditor` | Clip title and social caption. | — |
| AI usage / cost panel | `AiUsageCard` | Cost for this sermon by feature, tokens, all-sermons total. | — |

## Problems the redesign answers

1. The sermon and the clips, the actual product, sit below forms and cards. Nothing is the hero.
2. There is no single place to look at one thing: clips are a grid of small players; the master is one card among many.
3. The original recording is hidden in a `<details>` and never shown beside the edit.
4. The sermon boundary can only be nudged with buttons, not dragged.
5. Caption text is edited in a list away from the frame it will be burned into.
6. Every long action (upload, ordering, joining, edit, transcribe, AI judge, copy, render, publish) shares one look: a
   pulsing dot or bar with a label. Nothing says how far along it is or what comes next.
