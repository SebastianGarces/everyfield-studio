# Suno, distilled for the Studio dark redesign

Source: 58 Mobbin screenshots in `everyfield-studio-design/suno-refs/` (1920×1325 incl. a 120 px Mobbin footer). Every
claim cites the frame it comes from. Hex values were sampled from the JPEGs (6×6 px averages; text at the 97th
percentile of a crop), so treat them as ±2 steps. OKLCH via the standard sRGB→OKLab transform.

**INDEX.md mismatches** (cite by content, not by title): `16-library-history.jpg` is actually *Best of Pop + empty
Queue drawer*; `22-playlist-best-of-pop-queue.jpg` is *Library Songs with a toast*; `23-profile-gradient-header.jpg`
is *Best of Pop + full Queue + Add to Playlist modal*; `47-modal-add-to-playlist.jpg` is *Library History*. The
profile page appears only behind the modal in `49-modal-edit-profile.jpg`.

---

## 1. Layout and hierarchy

**App shell (every screen)**
- Fixed left sidebar ~252 px: wordmark + collapse chevron, avatar + name + credits, 8 nav items (icon + label),
  promo card pinned low, Labs/More at the bottom (`17-library-empty-songs.jpg`). Sidebar is the *same* colour as the
  page (`#101012`), separated only by a 1 px hairline (`#232325`). No sidebar "panel" look.
- Active nav = white text + filled icon; inactive = grey `~#6b6b6f` (`15-library-songs.jpg`). No pill/background
  highlight on the active item. Inline "+ Create" mini-pill sits on the Hooks row (`04-home-hero-promos.jpg`).
- Persistent bottom player bar ~105 px, full width of the content area, slightly lifted `#1a1a1c`, top hairline
  (`02-home-dark-moods.jpg`). Collapses to bare transport when nothing is loaded (`17-…`).
- Right-hand drawers (Queue, Comments, song detail) open *beside* content, never over it (`16-…`, `24-…`, `26-…`,
  `32-…`).

**Create workspace = three columns** (`32-create-workspace-preview.jpg`)
- Col 1 (~570 px): the form. Header row with credits pill · Simple/Advanced segmented · model dropdown. Stacked
  rounded "section cards"; sticky footer with trash icon button + full-width gradient **Create** (`28-…`, `29-…`).
- Col 2 (flex): breadcrumb `Workspaces > My Workspace` as the page title, search + Filters + Sort + pager, then the
  results list, then a docked "Challenges" status bar at the bottom (`27-…`, `31-…`).
- Col 3 (~380 px, on demand): detail drawer: big cover, stat pills (plays/likes/comments/share), title, "Add a
  Caption", primary "Remix/Edit", collapsible style text with copy icon, lyrics, "2m ago" (`32-…`). Closes with a
  circular ✕; the list shrinks to make room rather than being covered.
- Panels are separated by 1 px vertical hairlines, not by surface colour changes (`27-…`).

**Media is the hero**
- Cover art is the loudest element in every row/card; text is white-on-near-black with no coloured chrome around it
  (`11-explore-best-of-dark.jpg`, `14-explore-contests-studio.jpg`).
- Detail pages lead with a ~250 px cover + oversized title (`21-radio-playlist.jpg`, `24-song-detail-…`,
  `25-persona-detail.jpg`).
- The hook editor puts a single 9:16 video centred on a near-empty canvas, ~600 px tall, with everything else pushed
  to edges (`39-…`, `40-…`).

**Density and spacing**
- Content gutters ~20 px from sidebar; cards/rows on an 8 px grid; list rows are 141 px apart with an 84 px thumb
  (`15-…`). Grid tiles are ~250 px with ~22 px gaps (`12-explore-best-of-grid.jpg`).
- Corners: tiles/cards ~16–20 px, list thumbs ~10 px, modals ~32 px, buttons fully round (pill).
- Empty states are minimal: one grey line + a quiet button, top-aligned, no illustration (`17-…`, `27-…`), or icon +
  title + one sentence centred (`18-library-empty-studio-projects.jpg`).

## 2. Dark palette (sampled)

Neutrals are a single cool-grey ramp (hue ≈ 286, chroma ≈ 0.004). Surfaces step by ~1.5–3 L, not by borders.

| Role | Hex | OKLCH | Where |
|---|---|---|---|
| Page + sidebar bg | `#101012` | `oklch(17.4% 0.004 286)` | `17-…`, `27-…` |
| Scrim behind modals | `#060606` (≈ black 60–70 %) | `oklch(12.2% 0 0)` | `48-…` |
| Input / search field, section card | `#171719` | `oklch(20.5% 0.004 286)` | `17-…` search, `27-…` form card, `04-…` feed card |
| Raised bar (player, editor panel, challenge bar) | `#1a1a1c` | `oklch(21.9% 0.004 286)` | `17-…`, `39-…`, `27-…` |
| Skeleton block | `#1b1b1c`–`#1d1d1f` | `oklch(22–23% 0.004 286)` | `06-home-loading-skeleton.jpg` |
| Modal surface | `#1d1d1f` | `oklch(23.2% 0.004 286)` | `48-…`, `09-…` |
| Chip / filter pill fill | `#1f1f21`–`#212125` | `oklch(24–25% 0.006 286)` | `27-…` inspiration chips, `17-…` Filters |
| Hairline / divider | `#232325` | `oklch(25.7% 0.004 286)` | `17-…` sidebar edge |
| Nested group inside modal | `#26262a` | `oklch(27.0% 0.007 286)` | `48-…` field groups |
| Trim region fill | `#2c2c2e` | `oklch(29.4% 0.004 286)` | `39-…` |
| Text primary | `#ffffff` | `oklch(100% 0 0)` | titles, active nav |
| Text secondary (tabs, body) | `#c5c5c7` | `oklch(82.4% 0.003 286)` | `17-…` inactive tabs |
| Text tertiary (meta, placeholder, nav) | `#69696d`–`#7c7c80` | `oklch(52–58% 0.006 286)` | `15-…` descriptions, credits |
| Cream "primary" fill | `#f7f4ef` | `oklch(96.8% 0.007 81)` | `17-…` active chips, `15-…` Upgrade, `39-…` Next |
| Accent pink (signal) | `#fa409b`–`#fe429c` | `oklch(68% 0.233 356)` | `15-…` unread dot, `35-…` KEEP bar |
| Accent pink (outline) | `#de4484` | `oklch(62% 0.197 359)` | `39-…` trim border |
| Badge pink tint | `~#722b50` bg, pink text | `oklch(40% 0.109 351)` | `15-…` "v5 Preview", `02-…` "v5" |
| Success green text | `#60bb8a` on `#153821` | `oklch(72% 0.114 158)` | `27-…` "Time left 07:18" |

- **One accent, used as a signal**: pink marks *selection, new, in-range, timestamp* (`15-…` dot, `24-…` "at 01:44",
  `33-…` slider thumbs, `20-library-workspaces.jpg` active workspace name, `57-…` focused input border). It is never a
  big fill except the KEEP bar.
- **Primary action is cream, not accent**: Upgrade, Next, Save, Post, Select Video, Subscribe are `#f7f4ef` pills with
  near-black text (`39-…`, `48-…`, `42-…`, `38-…`). Warm off-white, not pure white.
- The only saturated *fill* is the gradient Create/Continue button (section 3).
- Generation placeholder tiles use muted, mid-L, moderate-chroma solids: indigo `#303964`, olive `#60530c`, green
  `#10602a`, violet `#44377f` (`30-…`, `34-…`): colour without competing with real covers.

## 3. Gradients and grain

**Where gradients appear**
- **Primary Create button** (`28-…`, `30-…`, `31-…`, `33-…`–`37-…`): horizontal warm blend: orange `#df6019` (L) →
  red-orange `#e34d31` (R) with a soft hot-pink bloom `#e43c7b` low-left of centre. Reads as a blurred blob, not a linear
  stop. Same treatment on onboarding Continue (`56-…`, `57-…`) and "Generate · 5 left" (`53-…`). Disabled = the same
  shape in `#18181a` with dim text (`27-…`) or the gradient at ~40 % opacity (`55-…`).
- **Magic-wand circular button** in orange (`#df4e2b`) next to text areas (`28-…`, `35-…`, `45-…`).
- **Ambient page glow**: a large blurred warm radial behind the home hero, peaking ~`#331c13` (`oklch(25% 0.04 42)`)
  above the headline and fading to `#101012` (`03-…`, `04-…`, `05-…`). On the prompt card it tints the inside brown.
- **Onboarding corners**: violet `#210530` top-left and orange/violet bottom-right blobs on `#101012` (`55-…`–`57-…`).
- **Pricing hero**: warm red-brown wash `#542e20` across the top, fading down (`54-plan-pricing.jpg`).
- **Promo card** in sidebar ("Go Pro"): orange → magenta → dark mesh, ~`#461c1c` at centre (`17-…`).
- **Genre/mood tiles**: full-saturation mesh gradients (pink/violet, orange, teal, lime, cobalt) with a 2–3 layer
  "stacked deck" lip peeking above each tile (`02-…`, `12-…`). Covers stand in for album art when none exists
  (`21-…` playlist cover, `15-…` "Lo-fi gardening" thumb).
- **Avatars and generated art**: soft two/three-colour mesh (pink/blue `57-…`; orange/magenta `48-…` persona blob;
  pink→peach→mint profile banner with hue slider `49-…`).
- **Badges**: "New Feature" tag is an orange→magenta mini-gradient (`52-modal-whats-new.jpg`).

**Colour family**: warm (orange 40–45° → red 30° → hot pink 355–5°), with violet ~290–310° only in ambient corners.
No blue/teal in UI chrome; cool colours appear only inside content art.

**Grain / noise**
- **Visible on the gradient buttons**: a fine speckle, measured luminance σ ≈ 4–8 on the Create button vs 0 on flat
  surfaces (`28-…`). Looks like ~1 px monochrome noise at roughly 8–12 % opacity, overlay blend.
- **Faint on ambient glows**: σ ≈ 1–1.6 on the pricing hero and onboarding corners (`54-…`, `56-…`), ≈ 0.9 on the home
  glow (`04-…`), versus σ = 0 on flat `#101012`. Read as ~3–5 % noise: enough to kill banding, not visible as texture
  at a glance. Clearly visible by eye on `54-…` and `57-…`.
- **Absent** on every flat surface, card, list row, modal and the editor canvas (`15-…`, `39-…`, `48-…`). Grain is
  reserved for colour.

## 4. Typography

- **Sans** (Suisse/Inter-like grotesk, neutral, tight): everything functional. Weights only Regular (~400) and Medium
  (~500); no bold UI text except contest headlines (`14-…`).
- **Condensed serif display** (a narrow transitional serif) for *moments*: page titles "Best Of" (`12-…`), playlist and
  persona names (`16-…`, `21-…`, `25-…`), modal titles "Post Hook", "Add to Playlist", "Notification Settings",
  "Generate Cover Art" (`42-…`, `23-…`, `50-…`, `53-…`), lyric option titles (`44-…`), onboarding questions (`55-…`), plan
  names (`54-…`). Ordinary utility headings stay sans ("Library", "Edit Hook", "Create a Persona" in `17-…`, `39-…`,
  `48-…`).
- **Monospace** for time and numeric readouts: duration overlays on thumbs `3:32` (`15-…`), editor clock
  `0:05 / 0:12` (`39-…`), trim-length bubble `2:30` (`39-…`), speed `3.00x` (`36-…`), "Time left 07:18" (`27-…`), and
  letter-spaced caps counts `1 SONG · 2 LOVES` (`25-…`), action labels `REMIX/SHARE` (`26-…`).
- Approx scale @1920: page title 36–40 (serif 56–64 on hero pages); section title 22 Medium; row title 18; body/desc
  15–16; meta/badges 12–13; nav 20.
- **Title vs metadata**: titles white Regular/Medium at 18; metadata one step smaller, grey `#6b6b6f`, single line,
  ellipsis (`15-…`, `21-…`). Separation is by colour + size, never by weight jumps or uppercase.
- **Casing**: Title Case for nav, buttons, tabs ("Upgrade for full song" is the exception, sentence case); ALL CAPS only
  in tiny tags ("NEW MODEL", "ARTIST OF THE WEEK", `01-…`, `04-…`) and the mono labels above.

## 5. Controls

- **Buttons** (all pills):
  - Primary: cream `#f7f4ef` fill, near-black text, 44–56 px tall (`39-…` Next, `48-…` Save full-width).
  - Hero: gradient + grain (section 3), 60 px, full-width in the form footer (`28-…`).
  - Secondary: `#1f1f21` fill, white text, no border ("Cancel" `39-…`, "Replace Video" `39-…`, "Reset filters" `17-…`).
  - Ghost/outline: 1 px `#3a3a3e` border, transparent ("See more" `02-…`, "Cancel" `49-…`, "Select This Option" `44-…`).
  - Icon buttons: 40 px circles, `#18181a` fill, grey glyph; active = cream circle with dark glyph (`15-…` like, `39-…`
    tool rail, `41-…` speaker).
  - Square-ish 60 px icon buttons for page actions (play/share/more) with ~6 px radius (`21-…`, `25-…`): the one
    place corners are tight.
- **Chips**: `#1f1f21` pills, 13–14 px text; selected = cream fill (`17-…` "Public", "Uploads"); filter chips show
  count "Filters (2) ▾" (`15-…`). Version badges are tiny outlined rects `v4.5-all`; "Studio" is a pink-outlined pill
  (`04-…`).
- **Segmented control**: pill track, selected segment a lighter `#2a2a2e` pill ("Simple | Advanced" `27-…`; Remix /
  Inspo / Mashup / Sample with a pink "Beta" flag `34-…`).
- **Tabs**: plain text row, selected = white + 2 px white underline, others `#c5c5c7`; full-width hairline below
  (`17-…`). Sub-tabs split the width 50/50 (`19-…`).
- **Inputs**: filled `#171719`, no border, pill or 12 px radius, placeholder grey (`17-…` search). In modals, fields sit
  inside a slightly lighter group card `#26262a` with the label on the group (`48-…`). Focus = 1 px pink border
  (`57-…`). Textarea "Song Description" is borderless inside its section card with a wand button top-right (`28-…`).
- **Sliders**: tick-mark track with a pink capsule thumb + right-aligned `50%` value (`33-…`); continuous slider with
  ring thumb and min/max labels under (`36-…`).
- **Toggles**: cream track + dark knob when on; grey knob in dark track when off (`50-…`, `42-…`).
- **Menus**: `#1f1f21` panel, 12 px radius, 50 px rows, white text, no icons except where meaningful, submenu
  flies out to the side (`07-home-theme-menu.jpg`, `08-home-more-menu.jpg`, `46-…`).
- **Modals**: `#1d1d1f`, 32 px radius, centred, circular ✕ top-right on a `#2a2a2e` disc, page scrim ~65 % black
  (`09-…`, `48-…`, `49-…`). Footer: secondary left, cream primary right or full-width (`49-…`, `48-…`).
- **Popovers** anchored to a tool rail: titled card with one-line explanation ("Only one audio source can play at a
  time") and per-row toggles (`41-hook-editor-audio-controls.jpg`).
- **Toast**: `#1f1f21` pill-rect, centred low, text + ✕, e.g. `Moved clips to "Sad songs"` (`22-…`).
- **Inline "dot" signals**: pink unread dot left of a new row (`15-…`, `31-…`); count badge on nav (`02-…`
  Notifications 1).

## 6. Loading and generation states

- **Page load = shape-matched skeletons** (`06-home-loading-skeleton.jpg`): hero block, then three columns of rows:
  square thumb, a long bar, a circle + short bar. Blocks `#1b1b1c`–`#1d1d1f` on `#101012` (ΔL ≈ 5): very quiet. A faint
  left→right sheen is visible in the hero block.
- **Generation = rows appear immediately, in place** (`30-create-generating.jpg`): the moment you press Create, N rows
  are inserted at the top of the list with:
  - a solid muted-colour square tile (indigo/olive/green, `#303964` etc.) holding a white circular spinner arc;
  - title and description replaced by two skeleton bars (`#1a1a1c`);
  - row actions (like/dislike/pin/share) rendered but dimmed, so the row's final shape is already there;
  - entitlement CTA ("Upgrade for full song") already visible on the right.
  The form stays live: you can queue another Create while these spin.
- **Completion = swap in place** (`31-create-generation-complete.jpg`): the tile becomes the cover with a mono duration
  overlay, bars become title + version badge + description, actions brighten, and a **pink dot** marks each row as
  new/unheard. No toast, no modal, no reflow of other rows.
- **Progressive results**: a shorter preview arrives as its own row (`v5 Preview`, `1:00`) beside the full one
  (`31-…`, `15-…`).
- **Long-wait messaging**: an empty results area says "Your generations will appear here." and a footer note: "Generations
  can take up to 5 minutes. You can close this window. We will alert you when your videos are ready." (`53-…`). The
  promise is: leave, we will notify.
- **Button busy state**: label swaps to "Redirecting…" with a small inline spinner, button greyed (`54-…` Premier card).
- **Docked status bar** with a ring counter `0/1` → green `5/5` and a mono countdown (`27-…`, `30-…`): a pattern for
  "progress toward N" pinned under the list.
- **Gaps in the pack**: no determinate progress bar or percentage for a long job anywhere; no stage list ("step 3 of
  6"); no ETA; no per-row "failed" state; no cancel on a generating row; the hook upload modal shows no upload progress
  (`38-…`). Studio must design these itself (section 9).

## 7. Players, lists, rows, queue

- **List row** (`15-…`, `47-…`): 84 px square thumb (10 px radius) with mono duration chip bottom-left on a dark
  translucent backing; title (white 18) + small outlined version badge + optional tag ("Mashup", "Upload" with icon);
  one-line grey description; a row of 40 px circular action buttons, the first showing a count ("▶ 2", "👍 1"); state pill
  "Published" (globe icon) in the same row; `⋯` circle far right. Pink dot in the left gutter for unread.
- **Liked = cream-filled** action circle; neutral = dark circle (`15-…`). State is shown by fill, not colour.
- **Feed row** (`02-…`): 64 px thumb, title + badge, artist, then mono-ish stat line ▶ 1.8K · 👍 51 · 💬 6.
- **Playlist row** (`16-…`, `21-…`): larger thumb with duration, title, avatar + author, description; right side
  "Remix ▾" cream split button, like/comment/share icons, kebab. Current track row gets a lighter `#1f1f21` band and
  a white outline on the thumb plus an animated bars glyph (`16-…`).
- **Bottom player** (`02-…`, `24-…`): left cover + title + artist; centre shuffle / prev / **cream circular play** /
  next / repeat, with mono `0:24` · thin 4 px scrubber (white fill, white knob) · `4:12`; right queue, like, dislike,
  comment, share, more, volume, info.
- **Queue drawer** (`23-…`, `24-…`): "Queue" title + "Clear queue" + ✕; sections "Now playing", "Next in queue",
  "Next from: Best of Pop"; compact rows (64 px thumb, title, one-line desc, author). Empty state: icon + "Queue is
  empty" (`16-…`). Footer toggles autoplay/loop with tooltip "Plays related songs when your queue ends".
- **Timestamped comments** jump to a time: pink "at 01:44" link (`24-…`). A useful pattern for review notes.

## 8. Editors

**Edit Hook (video + song trim)** (`39-…`, `40-…`, `41-…`)
- Full-bleed editor panel `#1a1a1c` inset 16 px inside the page, header "Edit Hook" left, secondary "Replace Video /
  Replace Song" pills right, footer Cancel + cream Next right-aligned.
- **Stage**: one 9:16 preview centred (~335×595), 16 px radius. Captions are **burned in live** on the frame,
  bottom-left, two lines, with **karaoke progress**: spoken words white, upcoming words grey ("Spinning in the
  sun|light") (`39-…`).
- **Transport row** directly under the stage: jump-to-start far left, play/pause centre with mono `0:04 / 0:10`,
  "Sync Audio With Video" ghost action far right.
- **Two stacked tracks**:
  1. Video **filmstrip** (repeated frames, ~60 px tall) with a white rounded trim frame and grip handles `|` at each
     end; outside the frame is dimmed; a white playhead line crosses it (`40-…`).
  2. Song **waveform** as thin white tick bars across the full width; the chosen window is a **pink-outlined**
     (`#de4484`) rounded rect with a lighter `#2c2c2e` fill for the played part; a cream mono bubble above it shows the
     window start `2:29` (`39-…`, `40-…`). You drag the window along the song independently of the video trim.
- **Tool rail** on the right edge: 4 stacked 52 px circles (cut, waveform, lyrics, volume); active = cream (`40-…`).
  Clicking one opens an anchored popover (`41-…`).
- Before media: same editor in a ghosted state behind an "Upload a Video" modal with constraints in small print
  ("9:16 portrait aspect ratio, duration between 10 seconds and 4 minutes, max file size 200 MB") (`38-…`).

**Extend: KEEP / RECREATE** (`35-create-extend-waveform.jpg`)
- Above the waveform, a labelled ruler: solid pink bar "KEEP ▸" over the kept span, hatched grey "RECREATE" over the
  rest. The kept waveform is bright white inside a pink-outlined box; the rest is dimmed grey.
- Under it, a mono field "Extend from 02:41.0" + "Select All". Range = coloured label + outline + brightness, three
  redundant cues.

**Sample selection** (`34-…`): pink selection box with a pink tab handle on top, mono "Selection 00:00.0 – 00:20.0"
fields, dashed "Drop here to replace" zone.

**Adjust Speed** (`36-…`): panel replaces the form column (title "Adjust Speed" + ✕); waveform card; giant mono
`3.00x`; slider with 0.25x–4.00x labels; "Keep Pitch" toggle; "Reset" ghost. The value is the hero, not the slider.

**Publish modal** (`42-hook-publish-modal.jpg`)
- Serif title "Post Hook". Left: 9:16 preview with a "Preview" pill, then **"Pick Cover Frame"** outline button and
  "Edit Video" below. Right: source card (thumb, title, `3:32 · jazz, lo-fi, soft`), caption textarea, a grouped card of
  toggles with info icons (Allow comments / Show Lyrics). Footer: cream "Post" right. The editor stays visible behind
  the scrim, so the user knows where they came from.

**Compare two AI options** (`44-lyrics-generate-two-options.jpg`): two columns, serif titles, full text, a
"Select This Option" outline button under each, prompt bar docked at the bottom to regenerate.

---

## 9. Apply to Studio

**Rules**

1. **One neutral ramp, flat surfaces.** Page = sidebar = `oklch(17.4% 0.004 286)`; step surfaces +1.5–3 L for
   input / raised bar / modal / nested group (table in §2). Separate panels with 1 px `oklch(25.7% 0.004 286)`
   hairlines, not borders on every card (`17-…`, `27-…`).
2. **Cream is the primary button; the accent is a signal.** Next / Save / Publish / Render = `#f7f4ef` pill. Use the
   Everyfield accent (Suno's pink role) only for selection, in-range, unread, focus and timestamps (`15-…`, `39-…`,
   `57-…`).
3. **Exactly one gradient + grain control per screen**: the irreversible "make" action (Upload & edit, Make clips,
   Render). Warm blob gradient, ~10 % mono noise overlay. Keep grain at ~3–5 % on any ambient glow (Upload hero,
   onboarding), and zero on flat UI (`28-…`, `54-…`, `04-…`).
4. **Sermon library = Suno Library list.** Row: 16:9 thumb of the edited master with mono duration chip; title + status
   badge (Edited / Needs review / Published); one-line meta (preached date · raw → edited length); action circles
   (play, YouTube, podcast, clips count); pink dot for "new since you last looked"; `⋯` far right. Filters as chips
   with counts, sort dropdown, search pill (`15-…`, `17-…`).
5. **New uploads appear as rows immediately**, like generating songs: a muted-colour tile with spinner, skeleton
   title, dimmed actions; they swap to the real row in place when done (`30-…` → `31-…`). Never block the list on an
   upload.
6. **Upload screen = Create column + list.** Left column: title, date, recording drop zone, optional bumpers as section
   cards; sticky gradient "Upload & edit" footer. Right: that church's recent sermons, so the new row lands where the
   user is looking (`28-…`, `32-…`). State constraints in small print inside the drop zone (`38-…`).
7. **Sermon workspace = one-item stage + media rail.** Centre: one large player (master, or a selected 9:16 clip) on an
   empty canvas, Edit Hook style (`39-…`). Right rail (~380 px, closable like `32-…`): the sermon's media: Master,
   Original, Clips (9:16 thumbs with duration chips), Published targets. Selecting an item swaps the stage, never
   navigates away.
8. **Original vs edit review side by side.** Two stacked tracks under the stage like `40-…`: top = original recording
   (filmstrip or speech/music bar), bottom = edited timeline; the kept sermon window is a pink-outlined, draggable
   region with grip handles and a mono start/end bubble; outside it is dimmed. Label regions KEEP / CUT in a ruler
   above, as in `35-…`. Mono time fields under it for typed precision.
9. **Clip trim timeline** = `39-…`/`40-…`: waveform as thin ticks, selection as outlined region with lighter fill for the
   played part, white playhead, mono `0:04 / 0:42` clock centred under the stage, tool rail on the right edge (snap
   to words, captions, audio, crop). Keep it in the same full-bleed editor panel with Cancel / cream Save at bottom
   right.
10. **Captions edited against the live frame.** Burn captions onto the stage preview with karaoke progress (spoken
    white, upcoming grey, `39-…`); clicking a word on the frame or in a transcript strip below opens an inline edit;
    the strip highlights the current line in the accent. No separate list of inputs.
11. **Rich progress for long jobs (fill Suno's gap).** On the row and the stage, show: the current stage name, a
    determinate bar where measurable (upload bytes, render frames), "step 3 of 6" with the remaining steps listed
    quietly, elapsed time in mono, and an honest estimate ("usually 4–6 min"). Pair it with Suno's promise: "You can
    leave this page; we'll show it here when it's ready" (`53-…`). Add what Suno lacks: failed state with Retry on the
    row, and Cancel.
12. **Docked job tray** under the list, modelled on the Challenges bar (`27-…`): ring counter "2/5 clips rendered",
    expandable to per-job rows. One place to watch everything running.
13. **Publish = Post Hook modal.** Left 9:16 (or 16:9) preview + "Pick cover frame" (scrub to choose the thumbnail);
    right: destination card (YouTube / podcast), AI title + description fields, privacy toggles in a grouped card,
    cream Publish bottom-right; keep the editor visible behind the scrim (`42-…`).
14. **Serif only for moments.** Use a condensed serif for the sermon title on its page, modal titles and empty-state
    headlines; everything else sans Regular/Medium; all times, durations and counts in mono with tabular figures
    (`12-…`, `42-…`, `39-…`).
15. **AI choices as side-by-side options.** When the AI proposes titles/captions/clip picks, show 2 options in columns
    with "Use this" under each and a regenerate bar docked below (`44-…`).

**What not to copy**
- Social/feed: likes, dislikes, play counts on your own work, follows, comments, emoji reactions, Hooks feed, Explore,
  Creators, Personas, contests (`10-…`, `24-…`, `26-…`).
- Monetisation: "Go Pro" sidebar card, "Upgrade for full song" on rows, credits counter in the header, Premier paywall,
  plan picker, "Earn credits" challenges with countdowns (`15-…`, `51-…`, `54-…`, `27-…`).
- The always-on bottom music player: Studio media plays in its stage; a global player would compete with it.
- Genre gradient tiles and stacked-deck covers as decoration; sermons have real frames to use as thumbnails.
- Model/version badges (`v4.5-all`, `v5 Preview`) on every row; show engine details only in the edit summary.
- Promo hero banners and "What's New" carousels on the working screens (`04-…`, `52-…`).
- Grey-on-grey tertiary text at ~`#666` for anything the pastor must read; Suno's descriptions are below comfortable
  contrast. Keep tertiary ≥ `oklch(62% …)` on `oklch(17%)`.
- Icon-only row actions without labels or tooltips; church staff need named actions.
