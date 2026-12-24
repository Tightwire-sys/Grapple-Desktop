import {
  NAMING_INPUT_MAX_CHARS,
  NAMING_MAX_TOKENS,
  NAMING_REASONING_MAX_TOKENS,
  NAMING_TITLE_MAX,
} from "./config";
import { plainTitle } from "./conversation";
import { reasoningMandatory } from "./effort";
import type { EffortCatalog } from "./effort";
import type { Conversation, ModelRef } from "./types";

export {
  NAMING_INPUT_MAX_CHARS,
  NAMING_MAX_TOKENS,
  NAMING_REASONING_MAX_TOKENS,
  NAMING_TITLE_MAX,
};

export const NAMING_SYSTEM_TEXT =
  "You name chats. Reply with a title of 2 to 6 words for the conversation below, in the language of the user's message, in sentence case, with no quotes and no ending punctuation. Reply with the title only.";

function cappedPart(text: string): string {
  const chars = Array.from(text);
  if (chars.length <= NAMING_INPUT_MAX_CHARS) return text;
  return `${chars.slice(0, NAMING_INPUT_MAX_CHARS).join("")}…`;
}

/** The one user message a naming request sends, with both parts capped at 4000 code points. */
export function namingUserText(input: { messageText: string; replyText: string }): string {
  return [
    "<message>",
    cappedPart(input.messageText),
    "</message>",
    "",
    "<reply>",
    cappedPart(input.replyText),
    "</reply>",
  ].join("\n");
}

/** The naming conversation: one user message, a fixed system text, no tools, web or memory. */
export function namingConversation(input: {
  id: string;
  title: string;
  model: ModelRef;
  messageId: string;
  createdAt: string;
  messageText: string;
  replyText: string;
  catalog?: EffortCatalog;
}): Conversation {
  const model: ModelRef = { provider: input.model.provider, id: input.model.id };
  const mandatory = reasoningMandatory(model, input.catalog ?? {});
  const openRouterOff = model.provider === "openrouter" && !mandatory;
  const openai = model.provider === "openai";
  const reasoningOff = model.provider === "deepseek" || openRouterOff;
  const maxOutputTokens =
    (model.provider === "openrouter" && !openRouterOff) || openai
      ? NAMING_REASONING_MAX_TOKENS
      : NAMING_MAX_TOKENS;
  return {
    id: input.id,
    title: input.title,
    model,
    system: NAMING_SYSTEM_TEXT,
    ...(reasoningOff ? { thinkingOff: true } : {}),
    ...(openai ? { effort: "low" as const } : {}),
    maxOutputTokens,
    messages: [
      {
        id: input.messageId,
        role: "user",
        text: namingUserText(input),
        createdAt: input.createdAt,
      },
    ],
  };
}

/** Turn a model's answer into a chat title, or "" when nothing usable is left. */
export function cleanChatName(raw: string): string {
  const firstLine = raw.split(/\r?\n/).find((line) => line.trim().length > 0) ?? "";
  let clean = plainTitle(firstLine);
  for (;;) {
    const before = clean;
    clean = clean
      .replace(/^[\s"'“”‘’`]+/, "")
      .replace(/[\s"'“”‘’`]+$/, "")
      .replace(/[.:;!?]+$/, "")
      .trim();
    if (clean === before) break;
  }
  clean = clean.replace(/\s+/g, " ").trim();
  if (clean.length === 0) return "";
  const chars = Array.from(clean);
  if (chars.length <= NAMING_TITLE_MAX) return clean;
  const head = chars.slice(0, NAMING_TITLE_MAX);
  for (let index = head.length - 1; index >= 0; index -= 1) {
    if (/\s/.test(head[index] ?? "")) {
      const cut = head.slice(0, index).join("").trim();
      if (cut.length > 0) return cut;
      break;
    }
  }
  return head.join("").trim();
}
