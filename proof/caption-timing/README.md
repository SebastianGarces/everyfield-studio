# Clip caption timing: Sunday Dec 6, "Take God Seriously" (10 clips)

## Update, Dec 8 (evening): the aligner now has a place for speech the transcript left out

**Verdict:** the measurable bar (at least 95% of words within 0.2 s, none over 0.4 s) is met on **7 of 10 clips**,
up from 5. The 3 that still fail fail on 3 distinct words. In each, the caption shows the word when it is spoken.
The reference ties it to a different saying of a stutter, 0.6–1.9 s away. Details are under "Words that still
miss" below. The literal bar (every word within 0.2 s) is still met on 0 of 10.

Same method as the Dec 8 table:
- **Reference:** whisper DTW on each reel, −80 ms.
- **Scorer:** the same, `scripts/after3.ts` (`after2.ts`'s scorer, unchanged).
- **Before:** main's code, re-run on the same inputs as "after".
- **After:** this PR.

| Clip | Rev | Words | Before (main): median / within 0.2 s / max | Over 0.4 s, before | **After (this PR): median / within 0.2 s / max** | Over 0.4 s, after | Bar (≥ 95% ≤ 0.2 s, none > 0.4 s) |
|---|---|---|---|---|---|---|---|
| 4783d20f | 3 | 313 | 40 ms / 99.0% / 280 ms | – | **40 ms / 99.0% / 280 ms** | – | PASS → **PASS** |
| 22bd445f | 3 | 137 | 40 ms / 95.6% / 1880 ms | “the” +1880, “walks” +620 | **40 ms / 95.6% / 1880 ms** | “the” +1880, “walks” +620 | FAIL → **FAIL** |
| d99a7f50 | 3 | 416 | 40 ms / 98.3% / 720 ms | “I'm” +720 | **40 ms / 98.3% / 720 ms** | “I'm” +720 | FAIL → **FAIL** |
| 2469d518 | 3 | 252 | 40 ms / 98.4% / 660 ms | “we” +660 | **40 ms / 98.8% / 360 ms** | – | FAIL → **PASS** |
| c1be7590 | 3 | 118 | 40 ms / 97.4% / 260 ms | – | **40 ms / 96.6% / 400 ms** ¹ | – | PASS → **PASS** |
| 934afdd2 | 2 | 200 | 40 ms / 99.5% / 260 ms | – | **40 ms / 99.5% / 260 ms** | – | PASS → **PASS** |
| 559a7903 | 2 | 136 | 40 ms / 96.3% / 1900 ms | “the” +1900, “walks” +620 | **40 ms / 97.1% / 620 ms** | “walks” +620 | FAIL → **FAIL** |
| b8611432 | 2 | 179 | 40 ms / 97.8% / 300 ms | – | **40 ms / 97.8% / 300 ms** | – | PASS → **PASS** |
| dbf4ad0d | 2 | 159 | 40 ms / 97.5% / 340 ms | – | **40 ms / 98.1% / 340 ms** | – | PASS → **PASS** |
| e4825448 | 2 | 150 | 40 ms / 98.7% / 640 ms ² | “things” −640 | **40 ms / 99.3% / 280 ms** | – | FAIL → **PASS** |

**Passes: 5/10 before, 7/10 after.**
- ¹ c1be7590's new max is −0.39999 s, right at the bar. See "Words that still miss", (d).
- ² The Dec 8 table had 3 misses on e4825448. Two of them ("we" and "is", in "WE KNOW WHO IS") came from a
  harness bug, not the product. See "Harness fix" below.
- The "before" column reproduces the Dec 8 table's numbers on every other clip, the same misses included.
- The 40 ms median is the reference's floor, not the aligner's (see the Dec 8 section).

### Root cause

The aligner's search (a CTC Viterbi pass in `apps/api/aligner/align.py`) had **no way to account for speech that
is not in the word list**. Its only moves were the listed letters, in order, and "blank". The word list comes from
whisper, which writes what the pastor meant, not every sound:
- It drops stutters ("the, the, the evidence"; "we… we prayed"), false starts ("and then the, um, the judge") and
  fillers.
- At a clip's edges, the audio can hold speech from before the first listed word or after the last.

With nowhere else to go, that speech was absorbed by the neighbouring listed word. The word got stretched over it,
or shifted onto it. Every real aligner error found on these clips is this one thing:
- **e4825448 “things”, 0.54 s early:** the reel's audio starts "…to you this morning, things are tough", and
  "this morning" is not in the list. "Things" was laid over "this". Audio: THINGS at 0.82 s; it was shown at 0.28 s.
- **22bd445f “then”, 0.44 s late** (main and still this PR on that clip; see (a)): "and then the, um, the judge".
  "Then" was laid over the first "the".
- **22bd445f / 559a7903 “evidence”, 0.2 s early:** "and the, the, the evidence". "Evidence" was stretched back over
  the third "the".
- **22bd445f / 559a7903 “the”, 1.9 s:** in "the, um, the judge", "the" went to whichever saying fit best. Nothing
  preferred the one the viewer hears first.
- **2469d518 “we”, 0.66 s:** "of we… we prayed". The same: whichever saying fit best.

A second, smaller cause is in the TS layer (`retime.ts`). The aligner answers word for word, in order. Its times
were nevertheless matched back to the transcript **by text** (longest common subsequence). A word said twice near
the edge of the aligned stretch could hand its time to the other saying. It did not fire on these 10 clips, but it
is the same class of bug ("repeated words"), and the fix is one line of intent: pair by position.

### What changed (product)

- **`align.py`: two new moves for the path between words.** The listed words are still placed in order, on their
  letters.
  1. **A stutter.** After a word, the path may say that word again right away (its letters, then a separator),
     any number of times, before moving on. Each repeated letter costs `REPEAT_PENALTY` (1.0, in log-probability).
     A stuttered word therefore stays on its **first** saying, when the viewer first hears it, instead of drifting
     to whichever saying fits best.
  2. **Unlisted speech.** After that, the path may pass through speech that is not in the list, up to the next
     word. Each 20 ms frame is scored as the frame's likeliest non-blank token less `UNLISTED_SPEECH_PENALTY`
     (2.0, i.e. 1/7 as likely). A frame the listed letters explain still prefers them. Speech they don't fit
     (−5 to −15 a frame) is now cheaper to call unlisted than to stretch a word over. Unlisted speech is also
     allowed before the first word and after the last.
  3. **A repeat cannot follow unlisted speech.** Otherwise a word could sit on an earlier, merely similar word
     ("this" for "things") and count the real one as its repeat. A test (below) found exactly that.
- **`retime.ts`: aligned times are paired by position, not by text** (`applyTimings`; `alignedWords` returns
  `[index, times]`).
- **Fallback chain is unchanged:** aligner → whisper → sermon-long times. Its tests still pass.
- **Speed:** unchanged. The 70 s range of 22bd445f takes 8.7 s with main's `align.py` and 8.7 s with this one,
  model load included. The state space at most doubles, and the inner loop is still one vectorised step per frame.

### Tests (behaviour, synthetic speech only)

- **`clips.test.ts`, "BUG-#47: speech the transcript left out (a lead-in, a repeated word, a filler) doesn't pull
  the words around it off time".**
  - Audio: macOS `say` speaks "this morning things are the the judge said well nothing today".
  - The aligner is given "things are the judge said nothing today".
  - Every listed word must start within 0.2 s of its first saying.
  - On main's `align.py` it fails: "things" lands on "this" (1.2 s early), and "the" on its second saying.
  - Runs where the aligner is installed (macOS). It is skipped elsewhere, like the existing aligner test.
- **"BUG-#47: each aligned time goes to the word it was found for, even when that word is also said just before
  the aligned stretch".**
  - A fake aligner. "the the" straddles the 2 s edge.
  - It fails on main's `retime.ts`.

### Words that still miss (over 0.4 s against the reference), and why

Evidence for each word is the **free CTC decode** of the reel audio (`scripts/decode.py`): wav2vec2's own letters
with times, not constrained by the transcript. The level track (`scripts/ctx.ts`) backs it up. Times are reel
seconds.

- **(a) 22bd445f “the” (+1.88 s): caption 28.96, reference 27.08.**
  - Audio: `AND@26.44 THEN@26.54 THE@26.98 … AM(um)@27.98 … THE@28.96 JUDGE@29.26`. There is a pause at
    28.3–28.8.
  - The pastor says "the", then "um", then restarts: "the judge".
  - The caption shows "THE" on the restart, 0.3 s before "judge". The reference ties it to the abandoned first
    "the". Both are spoken "the"s.
  - Here the aligner also put "then" on the first "the": 26.98, 0.44 s after "then" is said (0.38 s by the
    reference). **This one is a real caption error,** under 0.4 s.
  - On this clip the choice is a near-tie between two paths: the same audio aligned in a different window chooses
    differently.
    - 559a7903 is the same moment, aligned on its reel. There, "then" lands at 26.34 and "the" on the first saying,
      26.78, and both pass.
    - Re-running 22bd445f with 5 s of audio context per chunk (instead of 1 s) also gives 26.54 / 26.98.
  - That context change was **not** adopted. Across all 10 clips it only flips near-ties, and as many get worse:
    d99a7f50 "I'm" moves onto a bare "I", and c1be7590 "I" goes to −0.96 s. It nets 6/10, against 7/10 with 1 s.
- **(b) 22bd445f and 559a7903 “walks” (+0.62 s): caption 35.80, reference 35.18.**
  - Audio: `AND@34.98 WALK@35.12 … AND@35.70 WALKS@35.82 AWAY@36.14`. The pastor says "and walk… and walks away".
  - The caption shows "WALKS" when "walks" is said (35.82). The reference ties it to the first "walk", which has
    no s.
  - **The reference is wrong here.**
- **(c) d99a7f50 “I'm” (+0.72 s): caption 77.02, reference 76.30.**
  - Audio: `AND@76.20 I@76.36 I@76.72 I'M@77.02 DEFINITELY@77.20`. The pastor says "and I, I, I'm definitely not".
  - The caption shows "I'M" on the one saying of "I'm". The reference ties it to the first bare "I".
  - **The reference is wrong here.**
- **(d) c1be7590 “I” (−0.40 s; passes by 0.01 ms).**
  - Audio at the clip's end: `THIS MORNING@38.84 I@39.22 I@39.46 LIKE@39.70 I@40.22 PR…`, cut off at 40.55 s.
  - What was said: "this morning, I, I, like, I prepped this right over the week, and then this morning I came
    in…".
  - The rev-3 transcript lost "I, I, like, I prepped this right over the week and then this morning". So its
    "This morning I came in" belongs to the *second* "this morning", 2.3 s after the clip ends.
  - The caption's last word, "I", is placed at 39.78. That is not on a spoken "I": it sits between the "I" at 39.46
    and the one at 40.22, 0.44 s from the nearest. Main left this word outside the clip.
  - **This is a transcript-content error at the clip's edge.** The aligner can't fix words whisper never wrote.

So, by the audio, every remaining word over 0.4 s is shown on a saying of that word that the viewer hears. The
reference picked another saying. I'm not counting those as passes: the table above is the scorer's verdict, unchanged.

### Sensitivity (not tuned to these clips)

`UNLISTED_SPEECH_PENALTY = 2.0` was set before measuring (e^−2: 1/7 as likely as the best token). The sweep:
- **1.0: 6/10 pass.** Unlisted speech is too cheap. c1be7590's edge "I" snaps to an earlier saying (−0.96 s).
- **2.0: 7/10 pass.**
- **4.0: 7/10 pass, but a different 7.** Unlisted speech is too dear: c1be7590 fails on "singing" (−1.34 s), which
  is stretched over "sing, and our" again (the old failure). Meanwhile 559a7903 and 22bd445f's "walks" pass.
- **The fixes that hold at every value:** e4825448 "things" and 2469d518 "we".
- **The words that flip:** the near-ties at disfluencies listed above.

### Harness fix (affects only the numbers)

- **The bug:** `after2.ts` copied the stored caption text onto the re-timed lines line by line, whenever the line
  count matched. In e4825448 the new timings grouped words differently, so "WE KNOW WHO IS" was drawn on the words
  "WHO IS ACTUALLY LEADING". The "we" (+0.44 s) and "is" (+0.58 s) misses in the Dec 8 table were that.
- **What the aligner actually had:** we@43.40 and is@43.96. The free decode gives WE@43.40 and IS@43.96.
- **The fix:** `after3.ts` carries text edits word by word. The only edit in these clips is "Brian's" → "Bryan's"
  in dbf4ad0d.

### Audio-onset check

- Phrase onsets within 0.2 s: 130/149 with main's code, 128/149 with this PR. The per-clip median onset error is
  unchanged.
- **Where the 2 went:** 22bd445f and 559a7903. There, "evidence" moved to its own onset (13.74; decode E@13.76),
  and the onset check pairs the third "the"'s onset (13.50) with "evidence".

### How the numbers were made (scratch only)

- **Inputs, read only:** `master-r3.mp4` and the rev-2 reels.
- **Words cache:** the sermon's words cache was copied to scratch.
  - `words-r3.json` was rewritten at 17:03 today by a Redo clips run. Its text is unchanged, and its times are
    already aligner times.
  - So "before" was re-run on these same inputs rather than copied from Dec 8. It matches Dec 8 except for the
    harness fix.
- **Clip rows:** the same export as Dec 8 (`clips.json`, not in this public repo).
- **Nothing was written to the live database or media.** No database was needed: the harness reads the exported
  rows. `bun run check` used its own throwaway `studio_test_*` databases.
- **Reproduce:**
  1. `bash scripts/main-from-git.sh` (writes main's `retime.ts` and `align.py` into `scripts/main/`).
  2. `CODE=main bun scripts/after3.ts clips.json <dir> <sermon words dir> <sermon media dir>`, then the same with
     `CODE=branch`.
  3. Penalty sweep: `ALIGN_SCRIPT=<align.py copy> TAG=b1 …`.
- **Files:**
  - `offsets-dec8-evening.json`: every run's per-clip numbers and its words over 0.4 s.
  - `scripts/after3.ts`: the harness.
  - `scripts/decode.py`: the free CTC decode.
  - `scripts/ctx.ts`: caption vs reference vs level track around a time.
  - `scripts/dtw-lib.ts`, `scripts/truth.ts`: the reference, unchanged.
- **Kept out of this public repo:** the full per-word dumps and clip titles. They are in the design folder's copy
  of this README.

### For Sebastian

- Existing clips keep their caption times until clips are made again for the sermon (Redo clips, #46).
- Restart the worker after merging, so it runs the new `align.py`.
- Nothing else to install: same model, same Python packages.
