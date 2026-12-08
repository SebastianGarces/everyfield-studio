import { describe, expect, test } from "bun:test";
import { clipFileNames, GUIDE_RULE, guideTimeZone, postGuide, postingOrder, safeNamePart, type SharePackClip, sharePackName, youtubeStatus } from "./share-pack.ts";

const clip = (over: Partial<SharePackClip> = {}): SharePackClip => ({ title: "A clip", startSeconds: 0, socialCaption: "Post text.\n\n#faith", youtube: null, ...over });

describe("share pack names", () => {
  test("AC:SHARE-PACK-2 the zip is named '<Sermon title> - <Sunday date> - clips'", () => {
    expect(sharePackName("Take God Seriously", "2026-12-06")).toBe("Take God Seriously - 2026-12-06 - clips");
    // Characters no file system takes become dashes; a sermon without a date leaves the date out.
    expect(sharePackName("Take God Seriously | Micah 1:2–2:13", "2026-12-06")).toBe("Take God Seriously - Micah 1-2–2-13 - 2026-12-06 - clips");
    expect(sharePackName("???", null)).toBe("Sermon - clips");
  });

  test("AC:SHARE-PACK-3 clips are numbered in posting order: the rail's order, earliest moment first", () => {
    const ordered = postingOrder([clip({ title: "Third", startSeconds: 300 }), clip({ title: "First", startSeconds: 12 }), clip({ title: "Second", startSeconds: 95.5 })]);
    expect(clipFileNames(ordered)).toEqual(["01 - First.mp4", "02 - Second.mp4", "03 - Third.mp4"]);
    // Ten or more clips still sort by name; a hundred widens the number.
    expect(clipFileNames(Array.from({ length: 12 }, () => clip())).at(-1)).toBe("12 - A clip.mp4");
    expect(clipFileNames(Array.from({ length: 100 }, () => clip()))[0]).toBe("001 - A clip.mp4");
  });

  test("AC:SHARE-PACK-3 titles are made safe: illegal characters, duplicates, empty and over-long titles", () => {
    const names = clipFileNames([
      clip({ title: 'What is "good"? / Who decides: you\\me*<>|' }),
      clip({ title: "Same title" }),
      clip({ title: "Same title" }),
      clip({ title: "  ...  " }),
      clip({ title: "..hidden. " }),
      clip({ title: "Tab\there\nnewline" }),
      clip({ title: `${"Grace upon grace ".repeat(12)}end` }),
      clip({ title: "¿Quién es como Dios? 🙏" }),
    ]);
    expect(names.slice(0, 6)).toEqual([
      "01 - What is 'good' - Who decides - you-me.mp4",
      "02 - Same title.mp4",
      "03 - Same title.mp4",
      "04 - Clip.mp4",
      "05 - hidden.mp4",
      "06 - Tab here newline.mp4",
    ]);
    expect(new Set(names).size).toBe(names.length);
    for (const n of names) expect(n).not.toMatch(/[/\\:*?"<>|\u0000-\u001f]/);
    expect([...names[6]!].length).toBeLessThanOrEqual(5 + 80 + 4);
    expect(names[6]).toBe("07 - Grace upon grace Grace upon grace Grace upon grace Grace upon grace Grace upon.mp4"); // cut on a word
    expect(names[7]).toBe("08 - ¿Quién es como Dios 🙏.mp4");
    expect(safeNamePart("x".repeat(200), "Clip")).toHaveLength(80);
  });

  test("AC:SHARE-PACK-3 names fit in 255 UTF-8 bytes, whatever the script", () => {
    const bytes = (s: string) => new TextEncoder().encode(s).length;
    const emoji = "🙏".repeat(80);
    const cjk = "神的恩典".repeat(20);
    for (const title of [emoji, cjk, `${"Gracia ".repeat(10)}${emoji}`]) {
      const [clipName] = clipFileNames([clip({ title })]);
      expect(bytes(clipName!)).toBeLessThanOrEqual(255);
      expect(bytes(`${sharePackName(title, "2026-12-06")}.zip`)).toBeLessThanOrEqual(255);
      expect(clipName).not.toContain("\uFFFD"); // never cut inside a character
    }
    expect(bytes(safeNamePart(emoji, "Clip"))).toBe(180); // 45 emoji of 4 bytes
    expect(safeNamePart("short title", "Clip")).toBe("short title");
  });
});

describe("post guide", () => {
  const now = new Date("2026-12-08T15:00:00Z");
  const clips = [
    clip({ title: "Edited by hand", startSeconds: 10, socialCaption: "My own words.\n\n#grace #Micah" }),
    clip({ title: "Already up", startSeconds: 60, youtube: { videoId: "vidPosted", title: "Already up on YouTube", visibility: "public", publishAt: null } }),
    clip({ title: "Coming Saturday", startSeconds: 120, youtube: { videoId: "vidSched", title: "Coming Saturday", visibility: "private", publishAt: new Date("2026-12-12T14:00:00Z") } }),
    clip({ title: "No text", startSeconds: 180, socialCaption: null, youtube: { videoId: null, title: null, visibility: null, publishAt: null } }),
  ];
  const fileNames = clipFileNames(clips);
  const guide = postGuide({ sermonTitle: "Take God Seriously", sundayDate: "2026-12-06", churchName: "Vertical Church", timeZone: "America/Chicago", clips, fileNames, leftOut: 1, now });
  const section = (i: number) => guide.split(fileNames[i]!)[1]!.split(GUIDE_RULE + "\n")[1]!;

  test("AC:SHARE-PACK-4 lists every clip by file name with title, Instagram text, Shorts title and schedule", () => {
    expect(guide).toStartWith("POST GUIDE: Take God Seriously\nVertical Church · Sunday, December 6, 2026\n");
    for (const n of fileNames) expect(guide).toContain(`\n${n}\n`);
    expect(section(0)).toContain("\nTitle:\nEdited by hand\n\nInstagram post text:\nMy own words.\n\n#grace #Micah\n\nYouTube Shorts title:\nEdited by hand\n\nYouTube:\nNot posted yet\n");
    // A posted clip's Shorts title is the one it went up with.
    expect(section(1)).toContain("YouTube Shorts title:\nAlready up on YouTube\n");
    // Scheduled: day and time in the church's time zone.
    expect(section(2)).toContain("SCHEDULED. Goes public Saturday, December 12, 2026 at 8:00 AM CST.");
    expect(section(3)).toContain("Instagram post text:\n(None written. Write your own.)");
    expect(guide).toContain("1 more clip was still rendering or didn't render, so it isn't in this pack.");
  });

  test("AC:SHARE-PACK-6 posted, scheduled and uploading clips are marked so nobody posts them twice", () => {
    expect(section(0)).toContain("YouTube:\nNot posted yet");
    expect(section(1)).toContain("YouTube:\nPOSTED (Public). Don't post it there again. https://youtube.com/shorts/vidPosted");
    expect(section(2)).toContain("Don't post it there yourself. https://youtube.com/shorts/vidSched");
    expect(section(3)).toContain("YouTube:\nStudio is posting it to YouTube now. Don't post it there yourself.");
    // A scheduled time that has passed: it went public then (the row still says private).
    const later = postGuide({ sermonTitle: "T", sundayDate: null, churchName: null, timeZone: "UTC", clips: [clips[2]!], fileNames: ["01 - x.mp4"], leftOut: 0, now: new Date("2026-12-13T00:00:00Z") });
    expect(later).toContain("YouTube:\nPOSTED (went public December 12, 2026). Don't post it there again.");
    expect(later).toStartWith("POST GUIDE: T\n\n1 clip,");
    // A Private or Unlisted upload with no schedule still counts as posted there.
    const privateOne = clip({ youtube: { videoId: "v", title: "t", visibility: "unlisted", publishAt: null } });
    expect(youtubeStatus(privateOne, "UTC", now)).toStartWith("POSTED (Unlisted). Don't post it there again.");
  });

  test("a church time zone this computer doesn't know falls back to America/New_York instead of failing", () => {
    expect(guideTimeZone("Not/AZone")).toBe("America/New_York");
    expect(guideTimeZone("")).toBe("America/New_York");
    expect(guideTimeZone("America/Chicago")).toBe("America/Chicago");
    const bad = postGuide({ sermonTitle: "T", sundayDate: null, churchName: null, timeZone: "Not/AZone", clips: [clips[2]!], fileNames: ["01 - x.mp4"], leftOut: 0, now });
    expect(bad).toContain("Goes public Saturday, December 12, 2026 at 9:00 AM EST.");
  });
});
