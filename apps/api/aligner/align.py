"""
Forced alignment of known words to speech: wav2vec2 CTC (facebook/wav2vec2-base-960h, English, characters).

Reads JSON on stdin: {"wav": "<16 kHz mono 16-bit PCM WAV>", "words": ["Look", "at", ...]}
Writes JSON on stdout: {"model": "...", "words": [{"startSeconds": 1.23, "endSeconds": 1.5} | null, ...]}
A word with no letters the model knows (a number such as "3", or a symbol) comes back null; the caller places it.

The audio is turned into character probabilities in short chunks (memory stays flat for a 3-minute clip), then a
Viterbi pass finds the one path through the words' characters, in order, that best fits them: each word's start is
the first 20 ms frame of its first letter. Runs on the CPU, offline once the model is cached (HF_HOME).

Speech that is not in the word list: the words come from whisper, which writes what the speaker meant, not every
sound. It drops stutters ("the, the, the road"), false starts ("and then the, um, the road") and fillers, and the
audio can run past the first or last listed word. A path made only of the listed letters and blank has nowhere to
put that speech, so it stretches or shifts the nearest listed word onto it (measured up to 0.64 s off). So the path
may also take, between words, the word just said again (a stutter, or a restart after a filler: the word stays on
its first saying) and unlisted speech; see align().

Tests: `test_align.py` checks align() on made-up log-probabilities (numpy only, no model):
`python3 -m unittest discover -s apps/api/aligner -p 'test_*.py'`.
"""

import json
import sys
import wave

import numpy as np

# torch and transformers are imported where the model is used, so align() can be tested with numpy alone.

MODEL = "facebook/wav2vec2-base-960h"
RATE = 16000
CHUNK_SECONDS = 20.0
CONTEXT_SECONDS = 1.0  # audio either side of a chunk, so its edges are heard in context
# Log-probability cost of one 20 ms frame of speech that is not in the word list, below the frame's likeliest letter
# (e^-2: about 1/7 as likely), and of one frame of a repeated word's letters (half that). The mechanism (a filler
# state and a repeat loop in the CTC graph) is principled; the two values are not validated. They were chosen from a
# 3-point sweep (1.0, 2.0, 4.0) on the 10 clips of one sermon: lower let words snap to an earlier saying the
# transcript doesn't have, higher stretched words over unlisted speech again. Check them on other sermons (other
# speakers, music under speech, long pauses) before relying on them.
UNLISTED_SPEECH_PENALTY = 2.0
# A repeat that sounds like the word costs less than unlisted speech, so a stutter keeps the word on its first saying.
REPEAT_PENALTY = UNLISTED_SPEECH_PENALTY / 2


def read_wav(path: str) -> np.ndarray:
    with wave.open(path, "rb") as w:
        if w.getframerate() != RATE or w.getnchannels() != 1 or w.getsampwidth() != 2:
            raise ValueError(f"expected 16 kHz mono 16-bit PCM, got {w.getframerate()} Hz x{w.getnchannels()} {8 * w.getsampwidth()}-bit")
        return np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0


def emissions(model, processor, audio: np.ndarray) -> tuple[np.ndarray, float]:
    """Log-probabilities per 20 ms frame for the whole audio, computed chunk by chunk."""
    import torch
    hop = int(CHUNK_SECONDS * RATE)
    ctx = int(CONTEXT_SECONDS * RATE)
    stride = model.config.inputs_to_logits_ratio  # samples per output frame (320 = 20 ms)
    out = []
    for start in range(0, len(audio), hop):
        a = max(0, start - ctx)
        b = min(len(audio), start + hop + ctx)
        inputs = processor(audio[a:b], sampling_rate=RATE, return_tensors="pt")
        with torch.inference_mode():
            logits = model(inputs.input_values).logits[0]
        lp = torch.log_softmax(logits, dim=-1).numpy()
        skip = (start - a) // stride
        keep = (min(len(audio), start + hop) - start + stride - 1) // stride
        out.append(lp[skip : skip + keep])
    return np.concatenate(out), stride / RATE


def align(lp: np.ndarray, words: list[list[int]], sep: int, blank: int) -> list[list[int]]:
    """CTC Viterbi over the words' letters, in order: for each word, the frame each of its letters first appears on
    the best path, then the frame of the separator after it (-1 after the last word).

    Besides the listed letters and blank, the path may take, between two words:
    - a stutter: the word just said, said again right away (its letters less REPEAT_PENALTY each, then a
      separator), any number of times. "The, the, the road" keeps "the" on its first saying, when the viewer
      first hears it, if the sayings are about equally clear (a much clearer restart wins). Only a one-word repeat
      of the word just said is modelled: a multi-word restart ("and go… and goes") is taken as unlisted speech,
      and which saying each of its words lands on is not controlled.
    - unlisted speech ("um", a false start, several words), each frame scored as its likeliest letter less
      UNLISTED_SPEECH_PENALTY, or as the separator at no penalty: a word boundary after or between unlisted words
      is a pause, not speech. (Charged as speech, the boundary after a filler cost something only when the
      filler was unlisted, never when it was a listed word's: so the path put a word on its last saying, next to
      the word after it, and stretched the word before over the filler.)
    - after unlisted speech, a restart: the word just said, again (scored as a repeat), then the next word or
      more of the above. "The, um, the road" keeps "the" on its first saying. A restart must be the same word,
      so a word is not put on an earlier, merely similar one ("this, um, things"): the letters it lacks there
      cost more than the restart saves.
    Unlisted speech may also come before the first word and after the last.
    """
    if not words:
        raise ValueError("no words to align")
    # States. 0: nothing said yet. Then the main chain, one state per listed token (a word's letters, a separator
    # between words): state s emits tok[s - 1]. Then, for each word but the last, its repeat (a copy of its letters)
    # and its unlisted-speech state.
    tok: list[int] = []
    prev: list[int] = []  # the state a step into this one comes from
    starts: list[int] = []  # each word's first letter state
    ends: list[int] = []  # each word's last letter state
    for k, w in enumerate(words):
        if k:
            prev.append(len(tok))
            tok.append(sep)
        starts.append(len(tok) + 1)
        for c in w:
            prev.append(len(tok))
            tok.append(c)
        ends.append(len(tok))
    n_main = len(tok) + 1
    other = {}  # state -> its second predecessor
    unlisted_states: list[int] = []
    for k, w in enumerate(words[:-1]):
        sep_state = ends[k] + 1
        for i, c in enumerate(w):
            prev.append(sep_state if i == 0 else len(tok))
            tok.append(c)
        other[sep_state] = len(tok)  # back to the separator after the repeat
        repeat_start = len(tok) - len(w) + 1
        prev.append(sep_state)
        tok.append(blank)  # placeholder: unlisted speech is scored on its own
        unlisted_states.append(len(tok))
        other[repeat_start] = len(tok)  # a restart: the word said again after unlisted speech
        other[starts[k + 1]] = len(tok)  # the next word may follow unlisted speech
    S = len(tok) + 1
    T = lp.shape[0]
    if T < n_main - 1:
        raise ValueError(f"cannot align {n_main - 1} characters to {T} frames")
    tok_a = np.asarray([blank] + tok)
    prev_a = np.asarray([0] + prev)
    penalty = np.zeros(S, dtype=np.float32)
    penalty[n_main:] = REPEAT_PENALTY
    garbage = np.asarray(unlisted_states, dtype=np.int64)
    ends_open = np.asarray([0, n_main - 1])  # before the first word, after the last
    other_to = np.asarray(list(other.keys()), dtype=np.int64)
    other_from = np.asarray(list(other.values()), dtype=np.int64)
    other_of = dict(other)
    neg = np.float32(-1e30)
    score = np.full(S, neg, dtype=np.float32)
    score[0] = 0.0
    # how[t, s]: how state s was reached at frame t: 0 stayed, 1 stepped from prev_a[s], 2 from its second predecessor.
    how = np.zeros((T, S), dtype=np.uint8)
    letters = np.delete(lp, [blank, sep], axis=1).max(axis=1)
    unlisted = np.maximum(letters - UNLISTED_SPEECH_PENALTY, lp[:, sep])
    for t in range(T):
        emit = lp[t, tok_a] - penalty
        emit[garbage] = unlisted[t]
        stay = np.maximum(score + lp[t, blank], score + emit)
        stay[ends_open] = np.maximum(stay[ends_open], score[ends_open] + unlisted[t])
        step = score[prev_a] + emit
        step[0] = neg
        alt = np.full(S, neg, dtype=np.float32)
        alt[other_to] = score[other_from] + emit[other_to]
        best = np.maximum(stay, np.maximum(step, alt))
        how[t] = np.where(best == stay, 0, np.where(best == step, 1, 2))
        score = best
    if score[n_main - 1] <= neg / 2:
        raise ValueError("no alignment path")
    # Walk back from the end of the last word. Going back in time, the last entry into a state seen is its first.
    first = np.zeros(n_main, dtype=np.int64)
    s = n_main - 1
    for t in range(T - 1, -1, -1):
        h = how[t, s]
        if h and s < n_main:
            first[s] = t
        if h == 1:
            s = int(prev_a[s])
        elif h == 2:
            s = other_of[s]
        if s == 0:
            break
    if s != 0:
        raise ValueError("no alignment path")
    return [[int(first[starts[k] + i]) for i in range(len(w))] + [int(first[ends[k] + 1]) if k + 1 < len(words) else -1] for k, w in enumerate(words)]


def main() -> None:
    from transformers import Wav2Vec2ForCTC, Wav2Vec2Processor

    req = json.load(sys.stdin)
    processor = Wav2Vec2Processor.from_pretrained(MODEL)
    model = Wav2Vec2ForCTC.from_pretrained(MODEL).eval()
    vocab = processor.tokenizer.get_vocab()
    blank = vocab[processor.tokenizer.pad_token]
    sep = vocab["|"]
    audio = read_wav(req["wav"])
    lp, frame = emissions(model, processor, audio)

    words: list[list[int]] = []
    listed: list[int | None] = []  # each word's index in `words`, or None for one with no letters
    for w in req["words"]:
        chars = [vocab[c] for c in w.upper() if c in vocab and c not in ("|",) and c.isprintable() and (c.isalpha() or c == "'")]
        listed.append(len(words) if chars else None)
        if chars:
            words.append(chars)
    frames = align(lp, words, sep, blank)
    out = []
    for k in listed:
        if k is None:
            out.append(None)
            continue
        f = frames[k]
        # A word ends where its separator starts, or one frame after its last letter.
        end_frame = max(f[-2] + 1, f[-1])
        out.append({"startSeconds": round(f[0] * frame, 3), "endSeconds": round(end_frame * frame, 3)})
    json.dump({"model": MODEL, "words": out}, sys.stdout)


if __name__ == "__main__":
    main()
