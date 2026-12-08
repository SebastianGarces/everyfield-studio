import { expect, test } from "bun:test";
import { downloadName, showNotesFrom } from "./downloads.ts";

test("AC:PODCAST-DOWNLOAD show notes are the YouTube description without its Chapters block", () => {
  const description = [
    "This week we keep going through Micah, covering two heavy chapters.",
    "Scripture: Micah 1:2-16, John 10:11",
    "Chapters\n0:00 Welcome and singing the Word\n1:26 Trying to play God\n1:02:13 Invitation and prayer",
    "Take God Seriously · Vertical Church · December 6, 2026",
  ].join("\n\n");
  expect(showNotesFrom(description)).toBe(
    "This week we keep going through Micah, covering two heavy chapters.\n\nScripture: Micah 1:2-16, John 10:11\n\nTake God Seriously · Vertical Church · December 6, 2026",
  );
  // A description without chapters is kept whole.
  expect(showNotesFrom("One paragraph.")).toBe("One paragraph.");
});

test("AC:PODCAST-DOWNLOAD download names are the sermon title and date, safe for the attachment header", () => {
  expect(downloadName("Take God Seriously | Micah 1:2–2:13", "2026-12-06", "mp4")).toBe("take-god-seriously-micah-1-2-2-13-2026-12-06.mp4");
  expect(downloadName("¿Quién?", null, "mp3")).toBe("quien.mp3");
  expect(downloadName("!!!", null, "mp3")).toBe("sermon.mp3");
  expect(downloadName("x".repeat(300), "2026-12-06", "mp4")).toMatch(/^[\w.-]{1,120}$/);
});
