import { describe, expect, test } from "bun:test";
import { toSentences, type Word } from "../clips/pick.ts";
import { type CopyRequest, writeCopy } from "./copy.ts";
import { AiError, type AiModel } from "./model.ts";

/** 40 sentences, ~5 s each; sentence 3 cites Micah 6:8. */
const words: Word[] = [];
let t = 0;
for (let i = 0; i < 40; i++) {
  const text = i === 3 ? "Micah six eight says do justice and love mercy." : `This is sentence ${i} of the sermon today friends.`;
  for (const w of text.split(" ")) {
    words.push({ startSeconds: t, endSeconds: t + 0.3, text: w });
    t += 0.5;
  }
  t += 0.6;
}
const req: CopyRequest = {
  sentences: toSentences(words),
  sermon: { title: "Who Is Like the Lord?", preacher: "Pastor Sam", preachedOn: "2026-11-29", churchName: "Grace Church" },
  clips: [{ id: "clip1", startSeconds: 0, endSeconds: 40, text: "…" }],
};

const good = {
  youtube: {
    title: "Who Is Like the Lord? | Micah 6",
    summary: "Micah asks what God wants. The answer is justice, mercy and humility.",
    scripture: ["Micah 6:8"],
    chapters: [{ startSentence: 0, label: "Welcome" }, { startSentence: 12, label: "What God wants" }, { startSentence: 25, label: "Walk humbly" }],
  },
  clips: [{ id: "clip1", title: "What God Wants From You", caption: "Justice, mercy, humility. #bonus", hashtags: ["#faith", "Micah", "#church"], corrections: [] }],
};

function scripted(...answers: unknown[]): AiModel & { prompts: string[] } {
  const prompts: string[] = [];
  return {
    name: "scripted model",
    prompts,
    async generate({ prompt }) {
      prompts.push(prompt);
      const a = answers[prompts.length - 1];
      if (a instanceof Error) throw a;
      return a;
    },
  };
}

describe("AI publishing copy", () => {
  test("checks the copy, retries once with the exact problems, and builds the YouTube description itself", async () => {
    const bad = {
      youtube: {
        title: "YOU WON'T BELIEVE WHAT GOD WANTS FROM YOU — A SERMON ON MICAH!!",
        summary: "Micah.",
        scripture: ["Micah 6:8", "Romans 8:28"],
        chapters: [{ startSentence: 0, label: "Welcome" }, { startSentence: 1, label: "Too soon" }],
      },
      clips: [{ id: "clip1", title: "Fine", caption: "Fine.", hashtags: ["#faith"] }],
    };
    const model = scripted(bad, good);
    const got = await writeCopy(req, model);

    expect(model.prompts).toHaveLength(2);
    expect(got.problems[0]).toEqual([
      "The YouTube title is 63 characters; it must be at most 60.",
      "The YouTube title reads as clickbait (hashtags, ALL CAPS, !! or hype words); make it plain.",
      "The summary has 1 sentences; write 2 to 3.",
      '"Romans 8:28": the sermon never mentions Romans; list only references it cites.',
      'Chapter "Too soon" starts 5 s after "Welcome"; chapters must be at least 10 s apart (aim for a minute or more).',
      "Write at least 3 chapters (there are 1 usable).",
      'Clip "clip1" has 1 usable hashtags; give 3 to 5 like "#faith".',
    ]);
    expect(model.prompts[1]).toContain("It had these problems:\n- The YouTube title is 63 characters");

    expect(got.note).toBe("written by AI, scripted model on its second try");
    const s = req.sentences;
    expect(got.copy!.youtube.title).toBe("Who Is Like the Lord? | Micah 6");
    expect(got.copy!.youtube.description).toBe(
      "Micah asks what God wants. The answer is justice, mercy and humility.\n\nScripture: Micah 6:8\n\n" +
        `Chapters\n0:00 Welcome\n${ts(s[12]!.startSeconds)} What God wants\n${ts(s[25]!.startSeconds)} Walk humbly\n\n` +
        "Pastor Sam · Grace Church · 2026-11-29",
    );
    // Hashtags are normalised and kept out of the caption body.
    expect(got.copy!.clips.get("clip1")).toEqual({ title: "What God Wants From You", socialCaption: "Justice, mercy, humility.\n\n#faith #Micah #church", corrections: [] });
  });

  test("falls back (no copy, the usual titles stay) when the model fails or answers badly twice", async () => {
    const failed = await writeCopy(req, scripted(new AiError("timed out after 180 s")));
    expect(failed).toMatchObject({ copy: null, attempts: 1, note: "AI copy unavailable (timed out after 180 s), so the usual titles stay" });
    const twice = await writeCopy(req, scripted({ youtube: {} }, { youtube: {} }));
    expect(twice.copy).toBeNull();
    expect(twice.note).toMatch(/^AI copy unavailable \(The answer did not match the JSON schema/);
  });

  test("caption corrections: sound-alike one-word fixes pass through; the rest are refused without a retry", async () => {
    const clipText = "It's this naval gazing as if what we do is all about us.";
    const ask = { ...req, clips: [{ ...req.clips[0]!, text: clipText }] };
    const answer = {
      ...good,
      clips: [{ ...good.clips[0]!, corrections: [{ heard: "naval", meant: "navel" }, { heard: "gazing", meant: "staring" }, { heard: "us", meant: "ourselves" }] }],
    };
    const got = await writeCopy(ask, scripted(answer));
    expect(got.attempts).toBe(1);
    expect(got.copy!.clips.get("clip1")!.corrections).toEqual([{ heard: "naval", meant: "navel" }]);
    expect(got.copy!.refusedCorrections).toHaveLength(2);
  });
});

const ts = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;
