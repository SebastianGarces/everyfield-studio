"""
align() on made-up log-probabilities: no model, no audio, numpy only.

Run: python3 -m unittest discover -s apps/api/aligner -p 'test_*.py'
(`bun test` runs it too, through src/clips/align-py.test.ts, when a Python with numpy is found.)

Each frame is 20 ms. A "heard" token gets log-probability log(0.9); every other token shares the rest. A frame
heard as "-" is blank. The words are invented; nothing here comes from a real recording.
"""

import importlib.util
import inspect
import os
import sys
import unittest

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
# ALIGN_PY lets the same tests run against another align.py (e.g. main's), to show what they catch.
spec = importlib.util.spec_from_file_location("align_under_test", os.environ.get("ALIGN_PY", os.path.join(HERE, "align.py")))
align_py = importlib.util.module_from_spec(spec)
sys.modules["align_under_test"] = align_py
spec.loader.exec_module(align_py)

BLANK, SEP = 0, 1
LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ'"
VOCAB = {c: i + 2 for i, c in enumerate(LETTERS)}
V = 2 + len(LETTERS)


def frames(heard: str) -> np.ndarray:
    """Log-probabilities for a frame string: a letter, "|" (separator) or "-" (blank) per frame."""
    lp = np.full((len(heard), V), np.log(0.1 / (V - 1)), dtype=np.float32)
    for t, c in enumerate(heard):
        lp[t, BLANK if c == "-" else SEP if c == "|" else VOCAB[c]] = np.log(0.9)
    return lp


def starts(lp: np.ndarray, words: list[str]) -> list[int]:
    """The frame each word starts on, whichever align() signature this align.py has."""
    ids = [[VOCAB[c] for c in w.upper()] for w in words]
    params = list(inspect.signature(align_py.align).parameters)
    if "words" in params:
        return [f[0] for f in align_py.align(lp, ids, SEP, BLANK)]
    # Older align(lp, tokens, blank): one token list, separators between words; returns each token's first frame.
    tokens, first_token = [], []
    for k, w in enumerate(ids):
        if k:
            tokens.append(SEP)
        first_token.append(len(tokens))
        tokens.extend(w)
    found = align_py.align(lp, tokens, BLANK)
    return [found[i] for i in first_token]


class AlignTest(unittest.TestCase):
    def test_a_stuttered_word_stays_on_its_first_saying(self):
        # Heard: "the, the road", both sayings equally clear; listed: "the road". The word shows when it is first
        # heard. (A first saying much less clear than the restart loses to it: the repeat's letters cost more.)
        heard = "--T-H-E--|---" + "T-H-E-|--" + "R-O-A-D---"
        self.assertEqual(starts(frames(heard), ["the", "road"]), [heard.index("T"), heard.index("R")])

    def test_speech_left_out_of_the_transcript_does_not_pull_a_word_onto_it(self):
        # Heard: "um, so the road"; listed: "the road". "Um, so" is not in the transcript; "the" must start on "the".
        heard = "--U-M--|--S-O--|--" + "T-H-E-|-" + "R-O-A-D--"
        self.assertEqual(starts(frames(heard), ["the", "road"]), [heard.index("T"), heard.index("R")])

    def test_a_lead_in_that_sounds_like_the_first_word_is_skipped(self):
        # Heard: "this, things go"; listed: "things go". The word is not laid on the similar "this" before it.
        heard = "--T-H-I-S--|---" + "T-H-I-N-G-S-|-" + "G-O--"
        self.assertEqual(starts(frames(heard), ["things", "go"]), [heard.index("T", 14), heard.index("G", 26)])

    def test_plain_speech_is_placed_letter_on_letter(self):
        heard = "---G-O-|--N-O-W--"
        self.assertEqual(starts(frames(heard), ["go", "now"]), [heard.index("G"), heard.index("N")])


if __name__ == "__main__":
    unittest.main()
