"""
Forced alignment of known words to speech: wav2vec2 CTC (facebook/wav2vec2-base-960h, English, characters).

Reads JSON on stdin: {"wav": "<16 kHz mono 16-bit PCM WAV>", "words": ["Look", "at", ...]}
Writes JSON on stdout: {"model": "...", "words": [{"startSeconds": 1.23, "endSeconds": 1.5} | null, ...]}
A word with no letters the model knows (a number such as "3", or a symbol) comes back null; the caller places it.

The audio is turned into character probabilities in short chunks (memory stays flat for a 3-minute clip), then a
Viterbi pass finds the one path through the words' characters, in order, that best fits them: each word's start is
the first 20 ms frame of its first letter. Runs on the CPU, offline once the model is cached (HF_HOME).
"""

import json
import sys
import wave

import numpy as np
import torch
from transformers import Wav2Vec2ForCTC, Wav2Vec2Processor

MODEL = "facebook/wav2vec2-base-960h"
RATE = 16000
CHUNK_SECONDS = 20.0
CONTEXT_SECONDS = 1.0  # audio either side of a chunk, so its edges are heard in context


def read_wav(path: str) -> np.ndarray:
    with wave.open(path, "rb") as w:
        if w.getframerate() != RATE or w.getnchannels() != 1 or w.getsampwidth() != 2:
            raise ValueError(f"expected 16 kHz mono 16-bit PCM, got {w.getframerate()} Hz x{w.getnchannels()} {8 * w.getsampwidth()}-bit")
        return np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0


def emissions(model, processor, audio: np.ndarray) -> tuple[np.ndarray, float]:
    """Log-probabilities per 20 ms frame for the whole audio, computed chunk by chunk."""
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


def align(lp: np.ndarray, tokens: list[int], blank: int) -> list[int]:
    """CTC Viterbi: for each token, the frame where it first appears on the best path (tokens in order)."""
    T, N = lp.shape[0], len(tokens)
    if N == 0 or T < N:
        raise ValueError(f"cannot align {N} characters to {T} frames")
    neg = -1e30
    # trellis[t, j]: best score having emitted tokens[:j] by frame t (a frame either repeats the last state as
    # blank/stay, or moves on to the next token).
    trellis = np.full((T + 1, N + 1), neg, dtype=np.float32)
    moved = np.zeros((T + 1, N + 1), dtype=bool)
    trellis[0, 0] = 0.0
    tok = np.asarray(tokens)
    stay_blank = lp[:, blank]
    for t in range(T):
        stay = trellis[t] + stay_blank[t]
        stay[1:] = np.maximum(stay[1:], trellis[t, 1:] + lp[t, tok])  # held character
        step = np.full(N + 1, neg, dtype=np.float32)
        step[1:] = trellis[t, :-1] + lp[t, tok]
        moved[t + 1] = step > stay
        trellis[t + 1] = np.maximum(stay, step)
    first = [0] * N
    j = N
    for t in range(T, 0, -1):
        if j > 0 and moved[t, j]:
            first[j - 1] = t - 1
            j -= 1
    if j != 0:
        raise ValueError("no alignment path")
    return first


def main() -> None:
    req = json.load(sys.stdin)
    processor = Wav2Vec2Processor.from_pretrained(MODEL)
    model = Wav2Vec2ForCTC.from_pretrained(MODEL).eval()
    vocab = processor.tokenizer.get_vocab()
    blank = vocab[processor.tokenizer.pad_token]
    sep = vocab["|"]
    audio = read_wav(req["wav"])
    lp, frame = emissions(model, processor, audio)

    tokens: list[int] = []
    spans: list[tuple[int, int] | None] = []  # each word's [first, last] token index
    for w in req["words"]:
        chars = [vocab[c] for c in w.upper() if c in vocab and c not in ("|",) and c.isprintable() and (c.isalpha() or c == "'")]
        if not chars:
            spans.append(None)
            continue
        if tokens:
            tokens.append(sep)
        spans.append((len(tokens), len(tokens) + len(chars) - 1))
        tokens.extend(chars)
    first = align(lp, tokens, blank)
    words = []
    for k, span in enumerate(spans):
        if span is None:
            words.append(None)
            continue
        a, b = span
        # A word ends where the next token (its separator) starts, or one frame after its last letter.
        end_frame = first[b + 1] if b + 1 < len(first) else first[b] + 1
        words.append({"startSeconds": round(first[a] * frame, 3), "endSeconds": round(max(first[b] + 1, end_frame) * frame, 3)})
    json.dump({"model": MODEL, "words": words}, sys.stdout)


if __name__ == "__main__":
    main()
