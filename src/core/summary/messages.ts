import { userTextForProvider } from "../now";
import type { Conversation, Message } from "../types";

const SUMMARY_OPEN = "<summary_of_earlier_messages>";
const SUMMARY_CLOSE = "</summary_of_earlier_messages>";

export function safeSummaryText(text: string): string {
  return text.split(SUMMARY_CLOSE).join("<\\/summary_of_earlier_messages>");
}

/** The exact wrapper bytes `messagesForModel` sends for a summary. */
export function summaryBlock(text: string): string {
  return `${SUMMARY_OPEN}\n${safeSummaryText(text)}\n${SUMMARY_CLOSE}`;
}

/** The history one send hands the model, with the applied summary at the start. */
export function messagesForModel(conversation: Conversation): Message[] {
  const summary = conversation.summary;
  const messages = conversation.messages;
  if (summary === undefined) return messages;
  const upToIndex = messages.findIndex((message) => message.id === summary.upTo);
  if (upToIndex === -1) return messages;
  let firstKept = upToIndex + 1;
  while (firstKept < messages.length && messages[firstKept]?.role !== "user") firstKept += 1;
  if (firstKept >= messages.length) return messages;
  const kept = messages.slice(firstKept);
  const first = kept[0]!;
  const block = summaryBlock(summary.text);
  const prefixed: Message = {
    ...first,
    now: undefined,
    text: `${block}\n\n${userTextForProvider(first)}`,
  };
  return [prefixed, ...kept.slice(1)];
}
