# Suno-style dark redesign: what changed and why

Brief: Sebastian's ask of Dec 4, 2026 (`~/dev/everyfield-studio-design/brief.md`). What Suno does well:
[`suno-distilled.md`](suno-distilled.md). The screens before: [`studio-map.md`](studio-map.md). Screenshots:
[`proof/README.md`](proof/README.md).

## System

| Token / pattern | Value | From Suno |
|---|---|---|
| Canvas, surface, raised | `#101012`, `#171719`, `#1d1d1f` (oklch at hue 286, chroma 0.004) | sampled, `suno-distilled.md` §2 |
| Primary button | warm cream `#f7f4ef` pill, dark text | Next / Save / Post |
| Make-something button (`btn-create`) | orange `#df6019` → red-orange → hot-pink bloom, with grain | the Create button, `30-create-generating.jpg` |
| Pink `#fa409b` | a signal only: selection, focus, trim region, edited caption, "rendering" | trim region `39`/`40` |
| Grain | `grain` utility: tiled SVG fractal noise in `overlay`, 0.4 on buttons and covers, 0.18 (`grain-soft`) on glows, none on flat surfaces | §3 |
| Glow | `aurora`: warm radial blobs behind heroes and running jobs | home hero glow `04` |
| Covers | each sermon gets its own gradient (hue from its id), always with grain | song covers |
| Type | Inter; every time, duration and readout in a mono face | `0:04 / 0:10`, `3.00x` |
| Motion | Emil's rules: custom ease-out, ≤ 300 ms, `scale(0.97)` press, nothing on keyboard actions, shimmer and spinners respect reduced motion | `emil-design-eng` |

## Layout: one stage, one rail

The sermon page is a workspace: a **stage** that shows exactly one thing, and a **media rail** listing the edited
sermon and every clip. Picking a rail item puts it on the stage (`?clip=<id>`, `?tab=<tool>` in the URL, so a link
opens straight onto a clip's captions). The stage's tools sit in a pill tab bar:

- Sermon: **Watch** (cover with one big play button, four numbers under it), **Review the cut** (original and edit
  side by side), **Publish** (YouTube, podcast), **Details** (edit report, AI cost).
- Clip: **Watch**, **Captions**, **Trim**, **Post**, with previous / next.

## Design space: review and captions (principle-exhaust-the-design-space)

**Sermon review.** Options weighed:

1. *Stacked*: original under the edit. Cheap, but the eye can't compare two frames 600 px apart.
2. *Wipe / comparison slider* over one frame. Elegant for stills; wrong here because the two videos are not
   frame-aligned (the edit removes pauses and adds bumpers), so the wipe would lie.
3. *Side by side with cue buttons* (chosen). Two players at equal size; "Compare start" and "Compare end" cue both
   at the cut, one side plays sound (Hear original / Hear edit). Under them, the original's timeline with the
   sermon in a pink frame whose edges drag (Shift for fine moves, arrow keys on a focused edge). Clicking the bar
   cues the original there; dragging an edge scrubs the original to the edge so you see the frame you are cutting on.

**Captions.** Options weighed:

1. *List beside a still*: what existed, minus the frame.
2. *Type on the frame* (edit the burned-in text directly). Most direct, but a 9:16 frame fits one line, so moving
   between 30 lines becomes a hunt.
3. *Frame + line list + caption strip* (chosen). The clip plays in its real 9:16 crop with the caption drawn where
   the render burns it. Focusing a line jumps the frame to that line and pauses; typing updates the frame as you
   type; clicking the caption on the frame focuses its line; while playing, the line on screen is highlighted and
   kept in view. A strip of blocks under the frame is the caption timeline: edited lines show pink, the line on
   screen shows the gradient. ↑/↓ move between lines, ⌘↵ saves.

## Long actions

Suno shows a generation as a row that appears at once with a spinner on a coloured tile and skeleton text, and
says "can take up to 5 minutes". It has no stage list, no failure and no retry, so those are ours:

- `JobProgress` (edit, make clips, upload): what runs now with its live detail, "Step 3 of 6", a segmented meter
  (done segments in the gradient, the running one sweeping; it never invents a percentage), every step with its
  result, the elapsed time (stops when the job ends), a retry note, the failure once, and what you can do meanwhile.
- Make clips: the card plus ghost rows in the rail where the clips will land (the Suno pattern).
- One clip re-rendering: shimmer and spinner on its thumbnail, "rendering" on its row, a pill on its player.
- YouTube upload, podcast audio: one live line with spinner, step, detail and elapsed time.
- Upload: the same step card (upload → put in order → you check → join → check the video) with a real byte bar
  and a bar per file.
- Waveform and transcript loading in Trim: shimmer placeholders that say what is loading.

## Not copied

Social and feed features, credits and paywall, the always-on bottom player, version badges, decorative genre
tiles, and Suno's low-contrast grey descriptions (our faint text is a step lighter).

## Follow-ups

- Karaoke caption progress (spoken words white, upcoming grey, `40-hook-editor-video-filmstrip.jpg`) needs word
  timings per caption line in `ClipSummary`.
- A video filmstrip track over the trim waveform (`40`) needs thumbnails from the API.
- A light theme toggle (Suno has Dark / Light / System, `07`); this branch is dark only, as asked.
- "Pick cover frame" for clip posts (`42-hook-publish-modal.jpg`).
- Mobile pass: layouts collapse to one column and were sanity-checked, but not designed phone-first.
