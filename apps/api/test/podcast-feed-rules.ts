import { XMLParser, XMLValidator } from "fast-xml-parser";

/**
 * Apple Podcasts' feed requirements (podcasters.apple.com "Podcast RSS feed requirements") plus what Spotify
 * needs to verify the show (an itunes:owner email). Returns every problem found; empty means the feed passes.
 * Used by rss.test.ts and by the proof script against the live feed.
 */

const ITUNES_NS = "http://www.itunes.com/dtds/podcast-1.0.dtd";

/** Apple's top-level categories, and the subcategories of the one Studio uses. */
const APPLE_CATEGORIES: Record<string, string[]> = {
  Arts: [], Business: [], Comedy: [], Education: [], Fiction: [], Government: [], History: [], "Health & Fitness": [],
  "Kids & Family": [], Leisure: [], Music: [], News: [], "Society & Culture": [], Sports: [], Technology: [],
  "True Crime": [], "TV & Film": [], Science: [],
  "Religion & Spirituality": ["Buddhism", "Christianity", "Hinduism", "Islam", "Judaism", "Religion", "Spirituality"],
};

const RFC2822 = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} (GMT|[+-]\d{4})$/;

type Node = Record<string, unknown>;
const arr = <T>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
const text = (v: unknown): string => (typeof v === "string" || typeof v === "number" ? String(v) : ((v as Node | undefined)?.["#text"] as string | undefined) ?? "");

export function feedProblems(xml: string, opts: { requireOwnerEmail?: boolean } = {}): string[] {
  const problems: string[] = [];
  const valid = XMLValidator.validate(xml);
  if (valid !== true) return [`not well-formed XML: ${valid.err.msg} (line ${valid.err.line})`];
  if (!xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')) problems.push("missing UTF-8 XML declaration");

  const doc = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@", parseTagValue: false, parseAttributeValue: false }).parse(xml) as Node;
  const rss = doc.rss as Node | undefined;
  if (!rss) return ["root element is not <rss>"];
  if (rss["@version"] !== "2.0") problems.push('rss version must be "2.0"');
  if (rss["@xmlns:itunes"] !== ITUNES_NS) problems.push("itunes namespace missing or wrong");
  const ch = rss.channel as Node | undefined;
  if (!ch) return [...problems, "no <channel>"];

  for (const tag of ["title", "description", "language", "link"]) if (!text(ch[tag]).trim()) problems.push(`channel <${tag}> missing`);
  if (!/^[a-z]{2}(-[a-z]{2})?$/i.test(text(ch.language))) problems.push("channel <language> is not an ISO 639 code");
  if (!text(ch["itunes:author"]).trim()) problems.push("channel <itunes:author> missing");

  const image = (ch["itunes:image"] as Node | undefined)?.["@href"];
  if (typeof image !== "string" || !/^https?:\/\/.+\.(jpe?g|png)$/i.test(image)) problems.push("channel <itunes:image href> must be an http(s) .jpg or .png URL");

  const cats = arr(ch["itunes:category"] as Node | Node[] | undefined);
  if (cats.length === 0) problems.push("channel <itunes:category> missing");
  for (const c of cats) {
    const name = c["@text"] as string;
    if (!(name in APPLE_CATEGORIES)) problems.push(`itunes:category "${name}" is not an Apple category`);
    for (const sub of arr(c["itunes:category"] as Node | Node[] | undefined)) {
      if (!APPLE_CATEGORIES[name]?.includes(sub["@text"] as string)) problems.push(`itunes:category "${sub["@text"]}" is not a subcategory of "${name}"`);
    }
  }
  if (!["true", "false"].includes(text(ch["itunes:explicit"]))) problems.push('channel <itunes:explicit> must be "true" or "false"');

  const owner = ch["itunes:owner"] as Node | undefined;
  const email = text(owner?.["itunes:email"]);
  if (owner && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) problems.push("<itunes:owner> has no valid <itunes:email>");
  if (opts.requireOwnerEmail && !owner) problems.push("<itunes:owner><itunes:email> missing (Spotify verifies the show with it)");

  const guids = new Set<string>();
  arr(ch.item as Node | Node[] | undefined).forEach((item, i) => {
    const at = `item ${i + 1}`;
    if (!text(item.title).trim()) problems.push(`${at}: <title> missing`);
    const enc = item.enclosure as Node | undefined;
    if (!enc) problems.push(`${at}: <enclosure> missing`);
    else {
      if (!/^https?:\/\/.+\.mp3$/i.test(String(enc["@url"]))) problems.push(`${at}: enclosure url must be an http(s) .mp3 URL`);
      if (!(Number(enc["@length"]) > 0)) problems.push(`${at}: enclosure length must be the file size in bytes`);
      if (enc["@type"] !== "audio/mpeg") problems.push(`${at}: enclosure type must be audio/mpeg`);
    }
    const guid = text(item.guid);
    if (!guid) problems.push(`${at}: <guid> missing`);
    else if (guids.has(guid)) problems.push(`${at}: duplicate <guid> ${guid}`);
    guids.add(guid);
    if (!RFC2822.test(text(item.pubDate))) problems.push(`${at}: <pubDate> is not RFC 2822`);
    const dur = text(item["itunes:duration"]);
    if (!/^\d+$/.test(dur) && !/^(\d+:)?\d{1,2}:\d{2}$/.test(dur)) problems.push(`${at}: <itunes:duration> must be seconds or HH:MM:SS`);
    if (item["itunes:explicit"] !== undefined && !["true", "false"].includes(text(item["itunes:explicit"]))) problems.push(`${at}: <itunes:explicit> must be true/false`);
  });
  return problems;
}
