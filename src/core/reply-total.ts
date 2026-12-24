import type { ChatFile } from "./chat-file";
import type { ChatMessage } from "./chat-file";
import { receiptCostSummary } from "./cost";
import type { Receipt } from "./types";

export interface ReplyTotal {
  knownCents: number;
  unknown: boolean;
  allFree: boolean;
}

export interface ReplyTotalParts {
  receipt: Receipt;
  helpers?: readonly Receipt[];
  naming?: Receipt | null;
  summary?: readonly Receipt[];
  extra?: readonly Receipt[];
}

/** One sum for a reply: its receipt, helpers, chat name, summary calls and extras. */
export function replyTotal(input: ReplyTotalParts): ReplyTotal {
  const receipts: Receipt[] = [
    input.receipt,
    ...(input.helpers ?? []),
    ...(input.naming === null || input.naming === undefined ? [] : [input.naming]),
    ...(input.summary ?? []),
    ...(input.extra ?? []),
  ];
  let knownCents = 0;
  let unknown = false;
  let allFree = true;
  const seen = new Set<string>();
  for (const receipt of receipts) {
    if (seen.has(receipt.id)) continue;
    seen.add(receipt.id);
    const summary = receiptCostSummary(receipt);
    knownCents += summary.knownCents;
    if (summary.unknown) unknown = true;
    if (!summary.allFree) allFree = false;
  }
  return { knownCents, unknown, allFree };
}

function receiptForThread(
  chat: Pick<ChatFile, "threads" | "messages" | "receipts">,
  threadId: string,
): Receipt | undefined {
  const thread = chat.threads.find((item) => item.id === threadId);
  if (!thread) return undefined;
  const head = chat.messages.find((message) => message.id === thread.head);
  return head?.receiptId === undefined ? undefined : chat.receipts[head.receiptId];
}

/** Gather a reply's helpers, chat name, summary calls and research plan for a total. */
export function replyPartsForChat(
  chat: Pick<ChatFile, "threads" | "messages" | "receipts" | "summaries">,
  message: ChatMessage,
): {
  helpers: Receipt[];
  naming: Receipt | null;
  summary: Receipt[];
  extra: Receipt[];
} {
  const helpers: Receipt[] = [];
  const seen = new Set<string>();
  const seenReceiptIds = new Set<string>();
  const addHelper = (threadId: string): void => {
    if (seen.has(threadId)) return;
    seen.add(threadId);
    const receipt = receiptForThread(chat, threadId);
    if (receipt === undefined || seenReceiptIds.has(receipt.id)) return;
    seenReceiptIds.add(receipt.id);
    helpers.push(receipt);
  };
  for (const round of message.rounds ?? []) {
    for (const call of round.calls) {
      if (call.name !== "delegate" || call.helper === undefined) continue;
      addHelper(call.helper.threadId);
    }
  }
  const extra: Receipt[] = [];
  const addExtra = (id: string | undefined): void => {
    if (id === undefined || seenReceiptIds.has(id)) return;
    const receipt = chat.receipts[id];
    if (receipt === undefined) return;
    seenReceiptIds.add(id);
    extra.push(receipt);
  };
  if (message.research !== undefined) {
    addExtra(message.research.planReceiptId);
    for (const id of message.research.earlierReceiptIds ?? []) addExtra(id);
    for (const part of message.research.parts) {
      if (part.threadId === undefined) continue;
      addHelper(part.threadId);
    }
  }
  const naming =
    message.namingReceiptId === undefined
      ? null
      : (chat.receipts[message.namingReceiptId] ?? null);
  const summary: Receipt[] = [];
  const receipt = message.receiptId === undefined ? undefined : chat.receipts[message.receiptId];
  if (receipt?.summaryId !== undefined) {
    const entry = chat.summaries?.find((item) => item.id === receipt.summaryId);
    for (const id of entry?.receiptIds ?? []) {
      const item = chat.receipts[id];
      if (item !== undefined) summary.push(item);
    }
  }
  return { helpers, naming, summary, extra };
}
