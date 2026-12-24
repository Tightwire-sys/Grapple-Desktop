import { pathToMessage } from "./chat-file";
import type { ChatFile } from "./chat-file";
import { costFor, formatCents, receiptCostSummary } from "./cost";
import type { Message, Receipt } from "./types";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * 60 * MINUTE;
const WEEK = 7 * DAY;
const MONTH_DAY = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** A Date for an input timestamp; core never reads the clock itself. */
function at(ms: number): Date {
  return Reflect.construct(Date, [ms]) as Date;
}

function sameDay(left: Date, right: Date): boolean {
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  );
}

/** `10:42` today, `Dec 7 10:42` before. Local time. */
export function messageTime(ms: number, nowMs: number): string {
  const date = at(ms);
  const now = at(nowMs);
  if (Number.isNaN(date.getTime()) || Number.isNaN(now.getTime())) return "";
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (sameDay(date, now)) return time;
  return `${MONTHS[date.getMonth()] ?? ""} ${date.getDate()} ${time}`;
}

export interface CostTotal {
  knownCents: number;
  unknownCount: number;
}

interface CostScan extends CostTotal {
  descriptions: string[];
}

function unknownCostDescription(receipt: Receipt | undefined): string {
  if (!receipt) return "a reply with no receipt";
  const cost = costFor(receipt);
  const reason = cost.kind === "unknown" ? cost.reason : "";
  const provider =
    receipt.provider === "openrouter"
      ? "OpenRouter"
      : receipt.provider === "anthropic"
        ? "Claude"
        : receipt.provider === "ollama" || receipt.provider === "ollama-cloud"
          ? receipt.provider === "ollama-cloud" || receipt.ranOn === "ollama-cloud"
            ? "Ollama Cloud"
            : "Ollama"
          : receipt.provider;
  if ((receipt.provider === "ollama" || receipt.provider === "ollama-cloud") && /price/i.test(reason)) {
    return `${provider} ${receipt.model} isn't on the price list`;
  }
  if (receipt.provider === "openrouter") {
    return `OpenRouter didn't report a cost for ${receipt.model}`;
  }
  if (/token counts/i.test(reason)) {
    return `${provider} ${receipt.model} didn't report all token counts`;
  }
  return `${provider} ${receipt.model}: ${reason.replace(/\.$/, "")}`;
}

function scanCosts(
  messages: Message[],
  receipts: Record<string, Receipt>,
  sinceMs: number | null,
): CostScan {
  let knownCents = 0;
  let unknownCount = 0;
  const descriptions: string[] = [];
  const counted = new Set<string>();
  const addReceipt = (receipt: Receipt | undefined): void => {
    if (receipt === undefined) {
      unknownCount += 1;
      const description = unknownCostDescription(receipt);
      if (!descriptions.includes(description)) descriptions.push(description);
      return;
    }
    const summary = receiptCostSummary(receipt);
    knownCents += summary.knownCents;
    if (summary.unknown) {
      unknownCount += 1;
      const description = unknownCostDescription(receipt);
      if (!descriptions.includes(description)) descriptions.push(description);
    }
  };
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    if (sinceMs !== null && !(Date.parse(message.createdAt) >= sinceMs)) continue;
    if (message.receiptId && !counted.has(message.receiptId)) {
      counted.add(message.receiptId);
      addReceipt(receipts[message.receiptId]);
    }
    const namingId = message.namingReceiptId;
    if (namingId && !counted.has(namingId)) {
      counted.add(namingId);
      addReceipt(receipts[namingId]);
    }
    const planId = message.research?.planReceiptId;
    if (planId && !counted.has(planId)) {
      counted.add(planId);
      addReceipt(receipts[planId]);
    }
    for (const earlierId of message.research?.earlierReceiptIds ?? []) {
      if (counted.has(earlierId)) continue;
      counted.add(earlierId);
      addReceipt(receipts[earlierId]);
    }
  }
  for (const [id, receipt] of Object.entries(receipts)) {
    if (
      (receipt.aside !== true &&
        receipt.naming !== true &&
        receipt.summary !== true &&
        receipt.research !== "plan") ||
      counted.has(id)
    ) {
      continue;
    }
    if (sinceMs !== null && !(Date.parse(receipt.startedAt) >= sinceMs)) continue;
    addReceipt(receipt);
  }
  return { knownCents, unknownCount, descriptions };
}

/** The known part of a chat's costs and how many replies still have no known cost. */
export function costTotals(
  messages: Message[],
  receipts: Record<string, Receipt>,
  sinceMs: number | null = null,
): CostTotal {
  const { knownCents, unknownCount } = scanCosts(messages, receipts, sinceMs);
  return { knownCents, unknownCount };
}

/** `0.0034¢ + ?` when part is known, `?` when all are unknown, `0¢` when all free. */
export function formatCostTotal(total: CostTotal): string {
  if (total.unknownCount === 0) return formatCents(total.knownCents);
  if (total.knownCents === 0) return "?";
  return `${formatCents(total.knownCents)} + ?`;
}

/** A plain explanation for the title attribute when any reply's cost is unknown. */
export function costTotalTitle(
  messages: Message[],
  receipts: Record<string, Receipt>,
  sinceMs: number | null = null,
): string | null {
  const scan = scanCosts(messages, receipts, sinceMs);
  if (scan.unknownCount === 0) return null;
  const count =
    scan.unknownCount === 1
      ? "1 reply has no known cost"
      : `${scan.unknownCount} replies have no known cost`;
  const detail = scan.descriptions.join("; ");
  return detail.length > 0 ? `${count} (${detail})` : count;
}

/** The human-readable descriptions of this chat's unknown costs. */
export function unknownCostDescriptions(
  messages: Message[],
  receipts: Record<string, Receipt>,
  sinceMs: number | null = null,
): string[] {
  return scanCosts(messages, receipts, sinceMs).descriptions;
}

/** The cost of this chat's replies since local midnight; null when any is unknown. */
export function todayCents(
  chat: Pick<ChatFile, "messages" | "receipts">,
  midnightMs: number,
): number | null {
  const total = costTotals(chat.messages, chat.receipts, midnightMs);
  return total.unknownCount > 0 ? null : total.knownCents;
}

/** now under a minute, Nm, Nh, Nd within a week, then Mon D. */
export function ageLabel(modifiedMs: number, nowMs: number): string {
  const delta = Math.max(0, nowMs - modifiedMs);
  if (delta < MINUTE) return "now";
  if (delta < HOUR) return `${Math.floor(delta / MINUTE)}m`;
  if (delta < DAY) return `${Math.floor(delta / HOUR)}h`;
  if (delta < WEEK) return `${Math.floor(delta / DAY)}d`;
  return MONTH_DAY.format(modifiedMs);
}

/** Messages on every thread's visible head path, once each, in file order. */
function headPathMessages(chat: Pick<ChatFile, "messages" | "receipts" | "threads">): Message[] {
  const visible = new Set<string>();
  for (const thread of chat.threads) {
    for (const message of pathToMessage(chat, thread.head)) visible.add(message.id);
  }
  return chat.messages.filter((message) => visible.has(message.id));
}

/** A chat's visible tokens and total cents for the file viewer. Unknown is null, never 0. */
export function chatFacts(chat: Pick<ChatFile, "messages" | "receipts" | "threads">): {
  tokens: number | null;
  cents: number | null;
} {
  let tokens: number | null = 0;
  const counted = new Set<string>();
  const addUsage = (receipt: Receipt | undefined): void => {
    const usage = receipt?.usage;
    const input = usage?.inputTokens;
    const output = usage?.outputTokens;
    if (input === undefined || output === undefined) tokens = null;
    else if (tokens !== null) tokens += input + output;
  };
  for (const message of headPathMessages(chat)) {
    if (message.role !== "assistant") continue;
    if (message.receiptId && !counted.has(message.receiptId)) {
      counted.add(message.receiptId);
      addUsage(chat.receipts[message.receiptId]);
    }
    const namingId = message.namingReceiptId;
    if (namingId && !counted.has(namingId)) {
      counted.add(namingId);
      addUsage(chat.receipts[namingId]);
    }
    const planId = message.research?.planReceiptId;
    if (planId && !counted.has(planId)) {
      counted.add(planId);
      addUsage(chat.receipts[planId]);
    }
    for (const earlierId of message.research?.earlierReceiptIds ?? []) {
      if (counted.has(earlierId)) continue;
      counted.add(earlierId);
      addUsage(chat.receipts[earlierId]);
    }
  }
  for (const [id, receipt] of Object.entries(chat.receipts)) {
    if (
      (receipt.aside !== true &&
        receipt.naming !== true &&
        receipt.summary !== true &&
        receipt.research !== "plan") ||
      counted.has(id)
    ) {
      continue;
    }
    addUsage(receipt);
  }
  const total = costTotals(chat.messages, chat.receipts);
  return { tokens, cents: total.unknownCount > 0 ? null : total.knownCents };
}

/** Token counts in the readout's three bands: 940, 18.2k, 1.2M. */
export function formatTokens(tokens: number): string {
  if (!Number.isFinite(tokens)) return "?";
  const value = Math.max(0, tokens);
  if (value < 1000) return String(Math.round(value));
  if (value < 1_000_000) return `${(value / 1000).toFixed(1)}k`;
  return `${(value / 1_000_000).toFixed(1)}M`;
}
