# Caption aligner

Forced alignment for clip captions. Make clips already knows each clip's words; this places each one on the audio,
at its first letter, instead of trusting whisper's guess of when it was said.

- **Model:** `facebook/wav2vec2-base-960h`, English, character CTC, about 360 MB, MIT-licensed weights from Hugging Face.
  CPU only; about 7 s for a 40 s clip, plus model load.
- **Install, for your user only:** `bun run --filter @studio/api aligner:setup` (runs `setup.sh`). No sudo, no system
  packages. It needs `uv` (it keeps every package, dependencies included, at least 7 days old, like `bunfig.toml`). It creates `~/.cache/everyfield-studio/aligner/venv` (about 540 MB:
  torch, transformers, numpy from `requirements.txt`) and downloads the model into `~/.cache/everyfield-studio/aligner/hf`.
  Set `STUDIO_ALIGNER_HOME` to put both elsewhere. Packages published in the last 7 days are skipped, like `bunfig.toml`.
  Running it again reuses what is there.
- **First run:** until it is installed, the API logs `caption aligner: none (run … aligner:setup …)` and clips use
  whisper's per-clip times. After install, restart the worker; it logs `caption aligner: wav2vec2 …`.
- **At run time:** the model loads from the cache with `HF_HUB_OFFLINE=1`; nothing reaches the network.
- **When it fails** (a crash, too few words placed, a timeout from the job's signal), that clip falls back to whisper's
  times and the job log says `aligning a clip's words failed; using whisper's times for it`. Clips are always made.
- **Uninstall:** delete `~/.cache/everyfield-studio/aligner`.

**Speech that is not in the transcript.** Whisper leaves out stutters, false starts and fillers, and a clip's audio
can begin before its first listed word. The alignment path may take, between two words:
- the word just said, said again: a stutter, so the word stays on its first saying when the sayings are about
  equally clear;
- unlisted speech, at a cost per letter, so words the model hears are not skipped. A word boundary inside or after
  it costs nothing extra: it is a pause, not speech;
- after unlisted speech, the word just said, again: a restart after a filler ("the, um, the road"), so the word
  stays on its first saying there too.

Without that, the nearest listed word was stretched over the extra speech, up to about 0.6 s off.

- **Limits:**
  - Only a one-word repeat of the word just said is modelled, right away or after unlisted speech. A multi-word
    restart is unlisted speech.
  - The two costs (`UNLISTED_SPEECH_PENALTY`, `REPEAT_PENALTY`) were chosen from a 3-point sweep on the clips of
    one sermon. They are not validated on other sermons.
- **Tests:** `python3 -m unittest discover -s apps/api/aligner -p 'test_*.py'` checks the search on made-up
  log-probabilities (numpy only, no model). `bun test` runs it too when it finds a Python with numpy.

`align.py` reads `{wav, words}` JSON on stdin and writes each word's `{startSeconds, endSeconds}` (or null for a word
with no letters, like "3") on stdout. `src/clips/aligner.ts` runs it; `src/clips/retime.ts` decides when.
