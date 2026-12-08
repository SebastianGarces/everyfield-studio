/**
 * The share pack: one zip the pastor hands to whoever posts the clips (spec: design repo `specs/clip-share-pack.md`).
 * Every finished clip of the current edit, byte for byte the file Post to YouTube sends, numbered in posting order,
 * plus a plain-text post guide with the words to paste. Pure: the API reads the rows and streams the files.
 *
 * The guide is plain text (UTF-8): it opens on any phone or computer without an app, and text copied from it carries
 * no formatting into Instagram's or YouTube's text box.
 */

/** What the pack needs from a clip row (the hand-edited title and post text are the row's own columns). */
export interface SharePackClip {
  title: string;
  startSeconds: number;
  /** Post text with hashtags: AI-written, then the pastor's edits. */
  socialCaption: string | null;
  youtube: {
    /** Null while Studio's upload hasn't finished. */
    videoId: string | null;
    /** The title it went to YouTube with. */
    title: string | null;
    visibility: "public" | "unlisted" | "private" | null;
    publishAt: Date | null;
  } | null;
}

/** A name part's longest length, in characters, so a full path stays well under Windows' 260-character limit. */
export const NAME_MAX = 80;
/**
 * And in UTF-8 bytes: file systems and unzippers count a name's bytes (255 at most), and an emoji or CJK character is
 * 3 or 4 of them. With the number, the date and the extension around it, every name stays under 255.
 */
export const NAME_MAX_BYTES = 180;

const utf8Length = (s: string) => new TextEncoder().encode(s).length;

/**
 * A title as a file-name part, safe on Windows, macOS, Linux and phones. Of the characters some system refuses or reads
 * as a path (`/ \ : * ? " < > |` and control characters): `? * < >` are dropped ("Who decides?" → "Who decides"), a
 * double quote becomes a single one, and the separators `/ \ | :` become dashes. Runs of spaces collapse; leading or
 * trailing dots and spaces go (Windows drops them, macOS hides a leading dot). Cut at `max` characters or
 * `NAME_MAX_BYTES` UTF-8 bytes, whichever comes first, on a word when it can.
 */
export function safeNamePart(title: string, fallback: string, max = NAME_MAX): string {
  let s = title
    .normalize("NFC")
    .replace(/[\s\u0000-\u001f\u007f]+/g, " ")
    .replace(/[?*<>]/g, "")
    .replace(/"/g, "'")
    .replace(/: /g, " - ")
    .replace(/[/\\|:]/g, "-")
    .replace(/ {2,}/g, " ")
    .replace(/-{2,}/g, "-")
    .replace(/^[\s.-]+|[\s.-]+$/g, "");
  const chars = [...s];
  if (chars.length > max || utf8Length(s) > NAME_MAX_BYTES) {
    let cut = "";
    for (const ch of chars.slice(0, max)) {
      if (utf8Length(cut + ch) > NAME_MAX_BYTES) break;
      cut += ch;
    }
    const space = cut.lastIndexOf(" ");
    s = (space > cut.length / 2 ? cut.slice(0, space) : cut).replace(/[\s.-]+$/, "");
  }
  return s || fallback;
}

/** "Take God Seriously - 2026-12-06 - clips": the zip's name (and its one folder), without `.zip`. */
export function sharePackName(sermonTitle: string, sundayDate: string | null): string {
  return [safeNamePart(sermonTitle, "Sermon"), sundayDate, "clips"].filter(Boolean).join(" - ");
}

/** Posting order: the order the clips rail numbers them (Clip 01, 02…), earliest moment in the sermon first. */
export function postingOrder<T extends Pick<SharePackClip, "startSeconds">>(clips: readonly T[]): T[] {
  return [...clips].sort((a, b) => a.startSeconds - b.startSeconds);
}

/**
 * "01 - Trying to play God.mp4": numbered from 01, so names sort in posting order and two clips with the same title
 * never share a name. `clips` must already be in posting order.
 */
export function clipFileNames(clips: readonly Pick<SharePackClip, "title">[]): string[] {
  const width = Math.max(2, String(clips.length).length);
  return clips.map((c, i) => `${String(i + 1).padStart(width, "0")} - ${safeNamePart(c.title, "Clip")}.mp4`);
}

/** The line around each clip's file name: short enough not to wrap on a phone. */
export const GUIDE_RULE = "=".repeat(30);

/** The guide's file name inside the pack. */
export const POST_GUIDE_NAME = "Post guide.txt";

/** Studio's default zone, used when the church's setting isn't a zone this computer knows. */
export const FALLBACK_TIME_ZONE = "America/New_York";

/** The church's time zone, or the default when the setting isn't a valid IANA zone (the column is free text). */
export function guideTimeZone(timeZone: string | null | undefined): string {
  if (!timeZone) return FALLBACK_TIME_ZONE;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return timeZone;
  } catch {
    return FALLBACK_TIME_ZONE;
  }
}

/** "December 13, 2026" in the church's time zone. */
function dayText(at: Date, timeZone: string): string {
  return at.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone });
}

/** "Saturday, December 13, 2026 at 9:00 AM EST" in the church's time zone. */
function whenText(at: Date, timeZone: string): string {
  const day = at.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone });
  const time = at.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZoneName: "short", timeZone });
  return `${day} at ${time}`;
}

const VISIBILITY = { public: "Public", unlisted: "Unlisted", private: "Private" } as const;

/**
 * Where the clip stands on YouTube, said so a volunteer doesn't post it twice. Studio only posts to YouTube. A
 * scheduled time that has passed means it went public then (the row's visibility still says private). A Private or
 * Unlisted upload still counts as posted: the pastor chose to keep it there, and a second upload would duplicate it.
 */
export function youtubeStatus(c: SharePackClip, timeZone: string, now: Date): string {
  timeZone = guideTimeZone(timeZone);
  const y = c.youtube;
  if (!y) return "Not posted yet";
  if (!y.videoId) return "Studio is posting it to YouTube now. Don't post it there yourself.";
  const link = `https://youtube.com/shorts/${y.videoId}`;
  if (y.publishAt && y.publishAt.getTime() > now.getTime()) return `SCHEDULED. Goes public ${whenText(y.publishAt, timeZone)}. Don't post it there yourself. ${link}`;
  if (y.publishAt) return `POSTED (went public ${dayText(y.publishAt, timeZone)}). Don't post it there again. ${link}`;
  return `POSTED (${VISIBILITY[y.visibility ?? "private"]}). Don't post it there again. ${link}`;
}

export interface PostGuideInput {
  sermonTitle: string;
  /** "2026-12-06", or null when the sermon has no date. */
  sundayDate: string | null;
  churchName: string | null;
  /** The church's time zone, for scheduled times. */
  timeZone: string;
  /** In posting order, the same order as `fileNames`. */
  clips: readonly SharePackClip[];
  fileNames: readonly string[];
  /** Clips of this edit still rendering or that didn't render: not in the pack. */
  leftOut: number;
  now: Date;
}

function longDate(isoDate: string): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!)).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/**
 * The post guide: every clip by its file name, with its title, the Instagram post text, the YouTube Shorts title, and
 * where it stands on YouTube (scheduled day and time, posted, or not yet). Each field to paste sits alone on its lines.
 */
export function postGuide(p: PostGuideInput): string {
  const head = [
    `POST GUIDE: ${p.sermonTitle}`,
    [p.churchName, p.sundayDate ? longDate(p.sundayDate) : null].filter(Boolean).join(" · "),
    "",
    `${p.clips.length === 1 ? "1 clip" : `${p.clips.length} clips`}, numbered in the order to post them. Each video is the full-quality file, with captions.`,
    "Copy the text under each heading as it is. \"YouTube\" says whether Studio already posted or scheduled the clip there.",
    ...(p.leftOut > 0 ? [`${p.leftOut === 1 ? "1 more clip was" : `${p.leftOut} more clips were`} still rendering or didn't render, so ${p.leftOut === 1 ? "it isn't" : "they aren't"} in this pack.`] : []),
  ].filter((l, i) => i !== 1 || l);
  const blocks = p.clips.map((c, i) => {
    const shortsTitle = c.youtube?.videoId && c.youtube.title ? c.youtube.title : c.title;
    return [
      GUIDE_RULE,
      p.fileNames[i]!,
      GUIDE_RULE,
      "",
      "Title:",
      c.title,
      "",
      "Instagram post text:",
      c.socialCaption?.trim() || "(None written. Write your own.)",
      "",
      "YouTube Shorts title:",
      shortsTitle,
      "",
      "YouTube:",
      youtubeStatus(c, p.timeZone, p.now),
      "",
    ].join("\n");
  });
  return `${[...head, "", ...blocks].join("\n").trimEnd()}\n`;
}
