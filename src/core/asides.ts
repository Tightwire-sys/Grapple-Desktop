import {
  ASIDE_MAX_OUTPUT_TOKENS,
  ASIDE_OPENAI_MAX_OUTPUT_TOKENS,
  ASIDE_QUOTE_MAX_CHARS,
} from "./config";
import { effortLevelsFor, reasoningMandatory } from "./effort";
import type { EffortCatalog } from "./effort";
import type { Conversation, ModelRef } from "./types";

export const ASIDE_SYSTEM_TEXT =
  "You answer a short side question about a passage from an earlier reply in a chat. Answer in at most three short sentences, in plain words, with no headings or lists.";

/** Collapse whitespace runs to single spaces and trim. */
export function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** The passage an aside sends: whitespace collapsed, cut at the cap with an ellipsis. */
export function passageFromSelection(raw: string): string {
  const clean = collapseWhitespace(raw);
  const chars = Array.from(clean);
  if (chars.length <= ASIDE_QUOTE_MAX_CHARS) return clean;
  return `${chars.slice(0, ASIDE_QUOTE_MAX_CHARS).join("")}…`;
}

/** The quoted text as selected, keeping its line breaks. */
export function quotePassage(raw: string): string {
  return raw.replace(/\r\n?/g, "\n").trim();
}

/** Every line of a passage prefixed for Markdown. */
export function quoteMarkdown(passage: string): string {
  return passage
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
}

/** A message with the passage quoted at the top, a blank line, then the typed text. */
export function messageWithQuote(passage: string, text: string): string {
  return `${quoteMarkdown(passage)}\n\n${text}`;
}

/** A message with every quoted passage, separated by a blank line, then the typed text. */
export function messageWithQuotes(passages: readonly string[], text: string): string {
  return `${passages.map(quoteMarkdown).join("\n\n")}\n\n${text}`;
}

/** The one user message an aside sends, with the reply's exact stored Markdown. */
export function asideUserText(input: {
  replyText: string;
  passage: string;
  question: string;
}): string {
  return [
    "Here is a reply from earlier in the chat:",
    "",
    "<reply>",
    input.replyText,
    "</reply>",
    "",
    "The passage I'm asking about:",
    "",
    "<passage>",
    input.passage,
    "</passage>",
    "",
    input.question,
  ].join("\n");
}

/** The aside conversation: one user message, a fixed system text, and no tools, web or memory. */
export function asideConversation(input: {
  id: string;
  title: string;
  model: ModelRef;
  messageId: string;
  createdAt: string;
  replyText: string;
  passage: string;
  question: string;
  catalog?: EffortCatalog;
}): Conversation {
  const model: ModelRef = { provider: input.model.provider, id: input.model.id };
  const catalog = input.catalog ?? {};
  const effortInfo = effortLevelsFor(model, catalog);
  const lowEffort = effortInfo !== null && effortInfo.levels.includes("low");
  const openRouterOff =
    model.provider === "openrouter" && !reasoningMandatory(model, catalog);
  const reasoningOff = model.provider === "deepseek" || openRouterOff;
  return {
    id: input.id,
    title: input.title,
    model,
    system: ASIDE_SYSTEM_TEXT,
    maxOutputTokens:
      model.provider === "openai"
        ? ASIDE_OPENAI_MAX_OUTPUT_TOKENS
        : ASIDE_MAX_OUTPUT_TOKENS,
    ...(lowEffort ? { effort: "low" as const } : {}),
    ...(reasoningOff ? { thinkingOff: true } : {}),
    messages: [
      {
        id: input.messageId,
        role: "user",
        text: asideUserText(input),
        createdAt: input.createdAt,
      },
    ],
  };
}

/** Which 0-based occurrence of the passage contains the selection start. */
export function occurrenceForSelection(
  renderedText: string,
  passage: string,
  beforeText: string,
): number {
  const full = collapseWhitespace(renderedText);
  const needle = collapseWhitespace(passage);
  if (needle.length === 0) return 0;
  const starts: number[] = [];
  let from = 0;
  for (;;) {
    const index = full.indexOf(needle, from);
    if (index === -1) break;
    starts.push(index);
    from = index + needle.length;
  }
  if (starts.length === 0) return 0;
  const before = collapseWhitespace(beforeText).length;
  const covering = starts.findIndex(
    (start) => start <= before && before < start + needle.length,
  );
  if (covering !== -1) return covering;
  const beforeCount = starts.filter((start) => start < before).length;
  return Math.min(beforeCount, starts.length - 1);
}
