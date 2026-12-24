/** The tab title for a first message: its first 40 code points, without Markdown marks. */
export function titleFromMessage(text: string): string {
  return Array.from(plainTitle(text)).slice(0, 40).join("");
}

/** A readable title from the first meaningful line of some Markdown. */
export function plainTitle(markdown: string): string {
  let line = "";
  for (const raw of markdown.split(/\r?\n/)) {
    const candidate = raw.trim();
    if (candidate.length === 0 || candidate.startsWith("```")) continue;
    line = candidate;
    break;
  }

  line = line.replace(/^(?:#{1,6}\s+|>\s*|[-*]\s+|\d+\.\s+)+/, "");
  line = line.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
  line = line.replace(/\*\*|__|~~|`/g, "");
  line = line.replace(/(^|[\s(])([*_])([^*_\s][^*_]*?)\2(?=$|[\s).,!?:;])/g, "$1$3");
  line = line.replace(/\\([!-/:-@[-`{-~])/g, "$1");
  return line.replace(/\s+/g, " ").trim();
}
