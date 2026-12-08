export function dtwWords(json: any) {
  const out: { text: string; startSeconds: number }[] = [];
  for (const seg of json.transcription) for (const t of seg.tokens ?? []) {
    if (t.text.startsWith("[") || t.t_dtw == null || t.t_dtw < 0) continue;
    if (t.text.startsWith(" ") || !out.length) out.push({ text: t.text.trim(), startSeconds: t.t_dtw / 100 });
    else out.at(-1)!.text += t.text;
  }
  return out;
}
