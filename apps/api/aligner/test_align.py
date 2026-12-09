"""
align() on made-up log-probabilities: no model, no audio, numpy only.

Run: python3 -m unittest discover -s apps/api/aligner -p 'test_*.py'
(`bun test` runs it too, through src/clips/align-py.test.ts, when a Python with numpy is found.)

Each frame is 20 ms. A "heard" token gets log-probability log(0.9); every other token shares the rest. A frame
heard as "-" is blank. A lowercase letter is heard faintly: 0.5, against 0.5 for blank. The words are invented;
nothing here comes from a real recording.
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
        if c.islower():
            lp[t] = np.log(1e-3 / (V - 2))
            lp[t, BLANK] = lp[t, VOCAB[c.upper()]] = np.log(0.5 - 5e-4)
        else:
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

    def test_a_restart_after_a_filler_keeps_the_word_on_its_first_saying(self):
        # Heard: "bok zipo (faint) zip, uo, [pause] zip road"; listed: "bok zipo zip road". "Zip" shows when it is
        # first heard, not on the restart after the filler, and "zipo" stays on its own faint saying: it is not
        # stretched over the first "zip" and the filler's O. The pause is a word boundary held for several frames.
        heard = "--B-O-K-|--" + "z-i-p-o-|--" + "Z-I-P-|--" + "U-O-||||--" + "Z-I-P-|--" + "R-O-A-D--"
        self.assertEqual(
            starts(frames(heard), ["bok", "zipo", "zip", "road"]),
            [heard.index("B"), heard.index("z"), heard.index("Z"), heard.index("R")],
        )

    def test_a_restart_is_not_laid_on_an_earlier_merely_similar_word(self):
        # Heard: "so this, um, things go"; listed: "so things go". "Things" stays on "things": it is not put on "this"
        # with the real one counted as its restart.
        heard = "--S-O-|--" + "T-H-I-S-|--" + "U-M-|---" + "T-H-I-N-G-S-|-" + "G-O--"
        self.assertEqual(starts(frames(heard), ["so", "things", "go"]), [heard.index("S"), heard.index("T", 20), heard.index("G-O")])

    def test_plain_speech_is_placed_letter_on_letter(self):
        heard = "---G-O-|--N-O-W--"
        self.assertEqual(starts(frames(heard), ["go", "now"]), [heard.index("G"), heard.index("N")])


if __name__ == "__main__":
    unittest.main()
