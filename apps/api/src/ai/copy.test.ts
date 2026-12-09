import { describe, expect, test } from "bun:test";
import { toSentences, type Word } from "../clips/pick.ts";
import { type ClipCopyRequest, writeClipCopy, writeYouTubeCopy, type YouTubeCopyRequest } from "./copy.ts";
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
const sermon = { title: "Who Is Like the Lord?", preacher: "Pastor Sam", preachedOn: "2026-11-29", churchName: "Grace Church" };
const ytReq: YouTubeCopyRequest = { sentences: toSentences(words), sermon };
const clipReq: ClipCopyRequest = { ...ytReq, clips: [{ id: "clip1", startSeconds: 0, endSeconds: 40, text: "…" }] };

const summary = [
  "Micah asks the question every worshipper eventually asks: what does God actually want from me? Pastor Sam walks us through chapter six, where Israel offers bigger and bigger sacrifices.",
  "The answer is simpler and harder than any offering. God has already told us what is good: to do justice, to love mercy, and to walk humbly with Him every day.",
  "We close by looking at what that walk looks like at home, at work and in this church. None of it is earned; all of it is a response to a God who is near to the humble.",
];
const good = {
  title: "Who Is Like the Lord? | Micah 6",
  summary,
  takeaway: "This week, pick one person to show mercy to on purpose.",
  scripture: ["Micah 6:8"],
  chapters: [{ startSentence: 0, label: "Welcome" }, { startSentence: 12, label: "What God wants" }, { startSentence: 25, label: "Walk humbly" }],
};
const goodClips = { clips: [{ id: "clip1", title: "What God Wants From You", caption: "Justice, mercy, humility. #bonus", hashtags: ["#faith", "Micah", "#church"], corrections: [] }] };

function scripted(...answers: unknown[]): AiModel & { prompts: string[]; systems: string[] } {
  const prompts: string[] = [];
  const systems: string[] = [];
  return {
    name: "scripted model",
    prompts,
    systems,
    async generate({ prompt, system }) {
      prompts.push(prompt);
      systems.push(system);
      const a = answers[prompts.length - 1];
      if (a instanceof Error) throw a;
      return a;
    },
  };
}

describe("AI publishing copy", () => {
  test("BUG-take-god-seriously: the YouTube description summarizes the message in paragraphs; a title-and-date line is refused and asked again", async () => {
    // What the old prompt allowed: one line that only repeats the title.
    const bad = {
      title: "YOU WON'T BELIEVE WHAT GOD WANTS FROM YOU — A SERMON ON MICAH!!",
      summary: ["Who Is Like the Lord? · Pastor Sam · Nov 29, 2026"],
      takeaway: "Come back next week. Bring a friend.",
      scripture: ["Micah 6:8", "Romans 8:28"],
      chapters: [{ startSentence: 0, label: "Welcome" }, { startSentence: 1, label: "Too soon" }],
    };
    const model = scripted(bad, good);
    const got = await writeYouTubeCopy(ytReq, model);

    expect(model.prompts).toHaveLength(2);
    expect(got.problems[0]).toEqual([
      "The YouTube title is 63 characters; it must be at most 60.",
      "The YouTube title reads as clickbait (hashtags, ALL CAPS, !! or hype words); make it plain.",
      "The summary has 1 paragraphs; write 2 or 3.",
      "The summary is 10 words; write at least 70 on what the message teaches.",
      "The takeaway must be one sentence.",
      '"Romans 8:28": the sermon never mentions Romans; list only references it cites.',
      'Chapter "Too soon" starts 5 s after "Welcome"; chapters must be at least 10 s apart (aim for a minute or more).',
      "Write at least 3 chapters (there are 1 usable).",
    ]);
    expect(model.prompts[1]).toContain("It had these problems:\n- The YouTube title is 63 characters");
    // The transcript reaches the model, and the system prompt asks for a summary of the message, not the title.
    expect(model.prompts[0]).toContain("[3] ");
    expect(model.prompts[0]).toContain("Micah six eight says do justice and love mercy.");
    expect(model.systems[0]).toContain("the main points in the order the preacher makes them");

    expect(got.note).toBe("written by AI, scripted model on its second try");
    const s = ytReq.sentences;
    expect(got.copy!.title).toBe("Who Is Like the Lord? | Micah 6");
    expect(got.copy!.description).toBe(
      `${summary.join("\n\n")}\n\nThis week, pick one person to show mercy to on purpose.\n\nScripture: Micah 6:8\n\n` +
        `Chapters\n0:00 Welcome\n${ts(s[12]!.startSeconds)} What God wants\n${ts(s[25]!.startSeconds)} Walk humbly\n\n` +
        "Who Is Like the Lord? · Pastor Sam · Grace Church · November 29, 2026",
    );
  });

  test("clip copy is checked on its own: hashtags are normalised and kept out of the caption", async () => {
    const model = scripted({ clips: [{ ...goodClips.clips[0]!, hashtags: ["#faith"] }] }, goodClips);
    const got = await writeClipCopy(clipReq, model);
    expect(got.problems[0]).toEqual(['Clip "clip1" has 1 usable hashtags; give 3 to 5 like "#faith".']);
    expect(got.copy!.clips.get("clip1")).toEqual({ title: "What God Wants From You", socialCaption: "Justice, mercy, humility.\n\n#faith #Micah #church", corrections: [], overlayTitle: null, scripture: null });
  });

  test("falls back (no copy) when the model fails or answers badly twice", async () => {
    const failed = await writeYouTubeCopy(ytReq, scripted(new AiError("timed out after 180 s")));
    expect(failed).toMatchObject({ copy: null, attempts: 1, note: "AI copy unavailable (timed out after 180 s)" });
    const twice = await writeClipCopy(clipReq, scripted({ youtube: {} }, { youtube: {} }));
    expect(twice.copy).toBeNull();
    expect(twice.note).toMatch(/^AI copy unavailable \(The answer did not match the JSON schema/);
  });

  test("caption corrections: sound-alike one-word fixes pass through; the rest are refused without a retry", async () => {
    const clipText = "It's this naval gazing as if what we do is all about us.";
    const ask = { ...clipReq, clips: [{ ...clipReq.clips[0]!, text: clipText }] };
    const answer = { clips: [{ ...goodClips.clips[0]!, corrections: [{ heard: "naval", meant: "navel" }, { heard: "gazing", meant: "staring" }, { heard: "us", meant: "ourselves" }] }] };
    const got = await writeClipCopy(ask, scripted(answer));
    expect(got.attempts).toBe(1);
    expect(got.copy!.clips.get("clip1")!.corrections).toEqual([{ heard: "naval", meant: "navel" }]);
    expect(got.copy!.refusedCorrections).toHaveLength(2);
  });

  test("AC:scripture-suggest a reference the sermon names is kept, with the verse only when the clip reads it; anything else is dropped without a retry", async () => {
    const clipText = "Micah six eight says do justice and love mercy and walk humbly.";
    const ask = { ...clipReq, clips: [{ ...clipReq.clips[0]!, text: clipText }] };
    const answer = (scripture: unknown) => ({ clips: [{ ...goodClips.clips[0]!, overlayTitle: "What God Wants", scripture }] });
    const kept = await writeClipCopy(ask, scripted(answer({ reference: "Micah 6:8", text: "do justice and love mercy" })));
    expect(kept.attempts).toBe(1);
    expect(kept.copy!.clips.get("clip1")!.scripture).toEqual({ reference: "Micah 6:8", text: "do justice and love mercy" });
    // A verse the clip never says is not quoted (the reference stays).
    const fromMemory = await writeClipCopy(ask, scripted(answer({ reference: "Micah 6:8", text: "He has shown you, O mortal, what is good" })));
    expect(fromMemory.copy!.clips.get("clip1")!.scripture).toEqual({ reference: "Micah 6:8", text: null });
    // A book the sermon never names, or something that isn't a reference: no suggestion.
    for (const bad of [{ reference: "John 3:16", text: "" }, { reference: "the prophets", text: "" }]) {
      const got = await writeClipCopy(ask, scripted(answer(bad)));
      expect(got.attempts).toBe(1);
      expect(got.copy!.clips.get("clip1")!.scripture).toBeNull();
    }
  });

  test("AC:short-title the overlay title is kept only when short and shorter than the title; never with …", async () => {
    const answer = (overlayTitle: string) => ({ clips: [{ ...goodClips.clips[0]!, overlayTitle, scripture: null }] });
    expect((await writeClipCopy(clipReq, scripted(answer("What God Wants")))).copy!.clips.get("clip1")!.overlayTitle).toBe("What God Wants");
    for (const bad of ["What God Wants…", "What God Really Truly Wants From You", "What God Wants From You Today"]) {
      expect((await writeClipCopy(clipReq, scripted(answer(bad)))).copy!.clips.get("clip1")!.overlayTitle).toBeNull();
    }
  });
});

const ts = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;
