import { describe, expect, test } from "bun:test";
import type { Word } from "@studio/shared";
import { captionLines } from "../clips/captions.ts";
import { acceptCorrections, applyCorrections, checkCorrection } from "./corrections.ts";

const clip = "It's this naval gazing, as if their faith was about us. We prey for you, Micah.";

describe("caption corrections: acceptance", () => {
  test("a word swapped for one that sounds the same or is spelled nearly the same is accepted", () => {
    for (const [heard, meant] of [["naval", "navel"], ["their", "there"], ["prey", "pray"], ["Naval,", "navel"]]) {
      expect(checkCorrection({ heard: heard!, meant: meant! }, clip)).toMatchObject({ ok: true });
    }
  });

  test("rewording, other words, a different sound and words not in the clip are refused", () => {
    const refused = [
      ["naval gazing", "navel gazing"], // more than one word
      ["gazing", "staring"], // a different word, not a mishearing
      ["us", "ourselves"], // more than two letters change
      ["we", "me"], // sounds different (W000 vs M000)
      ["faith", "faithfulness"], // longer
      ["sermon", "salmon"], // not a word of this clip
      ["naval", "naval"], // no change
      ["Micah", "Mike-a"], // not a plain word
    ];
    for (const [heard, meant] of refused) expect(checkCorrection({ heard: heard!, meant: meant! }, clip).ok).toBe(false);
  });

  test("at most five per clip, and one per heard word", () => {
    const many = ["naval", "their", "prey", "this", "faith", "about"].map((h) => ({ heard: h, meant: h === "naval" ? "navel" : h === "their" ? "there" : h === "prey" ? "pray" : h === "this" ? "thiss" : h === "faith" ? "faithe" : "abouts" }));
    const out = acceptCorrections([...many, { heard: "naval", meant: "navell" }], clip);
    expect(out.accepted).toHaveLength(5);
    expect(out.refused.length).toBe(2);
  });
});

describe("caption corrections: applied to the words", () => {
  const words: Word[] = "It's this naval gazing, as if naval".split(" ").map((text, i) => ({ startSeconds: i, endSeconds: i + 0.8, text }));

  test("only words inside the clip change; punctuation and case stay; whisper's word is kept", () => {
    const { words: out, changed } = applyCorrections(words, { startSeconds: 0, endSeconds: 5 }, [{ heard: "naval", meant: "navel" }]);
    expect(changed).toBe(1);
    expect(out[2]).toEqual({ startSeconds: 2, endSeconds: 2.8, text: "navel", heard: "naval" });
    expect(out[6]!.text).toBe("naval"); // after the clip: unchanged
    expect(words[2]!.text).toBe("naval"); // the input is not modified
    expect(captionLines(out, 0, 5).map((l) => l.text).join(" ")).toContain("navel gazing");
  });
});
