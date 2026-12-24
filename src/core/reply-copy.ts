import type { Message, ToolRound } from "./types";

/** A reply's words as Markdown: each round's text, then the final text, without repeats. */
export function replyCopyText(
  message: Pick<Message, "text">,
  rounds: ReadonlyArray<Pick<ToolRound, "text">> = [],
): string {
  const parts: string[] = [];
  const roundTexts = new Set<string>();
  for (const round of rounds) {
    if (round.text.length === 0) continue;
    parts.push(round.text);
    roundTexts.add(round.text);
  }
  if (message.text.length > 0 && !roundTexts.has(message.text)) parts.push(message.text);
  return parts.join("\n\n");
}
