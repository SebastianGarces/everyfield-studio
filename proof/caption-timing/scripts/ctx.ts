import { readWavLevels } from "../../../apps/api/src/edit/analysis.ts";
import { dtwWords } from "./dtw-lib.ts";
const [t, a, b, tag] = [process.argv[2]!, +process.argv[3]!, +process.argv[4]!, process.argv[5] ?? "prior7"];
const lines = await Bun.file(`${t}-${tag}-lines.json`).json();
const cap = lines.flatMap((l: any) => (l.words ?? [l.startSeconds]).map((s: number, k: number) => ({ w: l.text.split(" ")[k], startSeconds: s })));
const ref = dtwWords(await Bun.file(`${t}-dtw.json`).json());
const reel = await Bun.file(`${t}.words.json`).json();
const f = (xs: any[], k: string) => xs.filter((x) => x.startSeconds >= a && x.startSeconds <= b).map((x) => `${x[k]}@${x.startSeconds.toFixed(2)}`).join(" ");
console.log("caption:", f(cap, "w"));
console.log("dtw    :", f(ref.map((r) => ({ ...r, startSeconds: r.startSeconds - 0.08 })), "text"));
console.log("whisper:", f(reel, "text"));
const db = (await readWavLevels(`${t}.wav`)).db;
let s = ""; for (let i = Math.round(a * 100); i < Math.round(b * 100); i += 2) { const v = db[i]!; s += v > -25 ? "#" : v > -35 ? "+" : v > -45 ? "-" : "."; if ((i / 2) % 50 === 49) s += "|"; }
console.log(`dB 20ms from ${a}:`, s);
