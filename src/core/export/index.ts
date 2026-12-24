import { threadPath } from "../chat-file";
import type { ChatFile } from "../chat-file";
import { promptTokensForCall } from "../cache";
import { modelLabel } from "../config";
import { formatCents, formatEstimateCents } from "../cost";
import { baseName } from "../paths";
import { durationText } from "../receipt";
import { replyPartsForChat, replyTotal } from "../reply-total";
import type { ReplyTotal } from "../reply-total";
import { replyCopyText } from "../reply-copy";
import { toolLabel } from "../tools/labels";
import { stepState } from "../tools/steps";
import { insertCitationMarks, sourceHost, WEB_SEARCH_STEP_NAME } from "../web-search";
import type { ModelRef, Receipt, ToolCall, ToolRound } from "../types";
import { hideKeys } from "./keys";

export interface ExportSwitches {
  receipts: boolean;
  images: boolean;
  steps: boolean;
}

export const EXPORT_DEFAULT_SWITCHES: ExportSwitches = {
  receipts: true,
  images: true,
  steps: false,
};

export interface ExportImageData {
  mediaType: string;
  base64: string;
}

export interface ExportAttachment {
  kind: "image" | "file";
  name: string;
  dataUrl?: string;
}

export interface ExportUserEntry {
  kind: "user";
  text: string;
  attachments: ExportAttachment[];
}

export interface ExportReceiptRow {
  label: string;
  value: string;
}

export interface ExportReceipt {
  rows: ExportReceiptRow[];
  total?: string;
}

export interface ExportSource {
  number: number;
  url: string;
  title?: string;
}

export interface ExportReplyEntry {
  kind: "reply";
  markdown: string;
  steps: string[];
  receipt?: ExportReceipt;
  sources: ExportSource[];
}

export type ExportEntry = ExportUserEntry | ExportReplyEntry;

export interface ExportHeader {
  replyCount: number;
  modelText: string;
  dateText: string;
  totalText?: string;
  sentence: string;
}

export interface ExportData {
  title: string;
  switches: ExportSwitches;
  header: ExportHeader;
  entries: ExportEntry[];
}

export interface ExportResult {
  data: ExportData;
  hiddenKeys: number;
}

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const IMAGE_MEDIA_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);

function count(value: number): string {
  return new Intl.NumberFormat("en-US").format(value);
}

function at(ms: number): Date {
  return Reflect.construct(Date, [ms]) as Date;
}

interface DayParts {
  year: number;
  month: number;
  day: number;
  ms: number;
}

function dayParts(iso: string): DayParts | null {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const date = at(ms);
  return {
    year: date.getFullYear(),
    month: date.getMonth(),
    day: date.getDate(),
    ms,
  };
}

function dateRangeText(dates: readonly string[]): string {
  const parts = dates
    .map(dayParts)
    .filter((part): part is DayParts => part !== null)
    .sort((left, right) => left.ms - right.ms);
  const first = parts[0];
  const last = parts[parts.length - 1];
  if (first === undefined || last === undefined) return "";
  const month = (value: number) => MONTHS[value] ?? "";
  if (first.year === last.year && first.month === last.month && first.day === last.day) {
    return `${month(first.month)} ${first.day}, ${first.year}`;
  }
  if (first.year === last.year && first.month === last.month) {
    return `${month(first.month)} ${first.day} to ${last.day}, ${first.year}`;
  }
  if (first.year === last.year) {
    return `${month(first.month)} ${first.day} to ${month(last.month)} ${last.day}, ${first.year}`;
  }
  return `${month(first.month)} ${first.day}, ${first.year} to ${month(last.month)} ${last.day}, ${last.year}`;
}

function modelFor(
  receipt: Receipt | undefined,
  fallback: ModelRef,
): ModelRef {
  if (receipt !== undefined) {
    return { provider: receipt.provider, id: receipt.answeredModel ?? receipt.model };
  }
  return fallback;
}

function labelFor(model: ModelRef): string {
  return modelLabel(model);
}

function headerFor(input: {
  replies: Array<{
    createdAt: string;
    model: ModelRef;
    receipt?: Receipt;
    total?: ReplyTotal;
  }>;
  receiptsOn: boolean;
}): ExportHeader {
  const { replies, receiptsOn } = input;
  const replyCount = replies.length;
  if (replyCount === 0) {
    return { replyCount: 0, modelText: "", dateText: "", sentence: "" };
  }
  const labels: string[] = [];
  for (const reply of replies) {
    const label = labelFor(reply.model);
    if (!labels.includes(label)) labels.push(label);
  }
  const modelText =
    labels.length === 1
      ? (labels[0] ?? "")
      : labels.length === 2
        ? `${labels[0]} and ${labels[1]}`
        : `${labels.length} models`;
  const dateText = dateRangeText(replies.map((reply) => reply.createdAt));
  let totalText: string | undefined;
  if (receiptsOn) {
    let cents = 0;
    let known = true;
    for (const reply of replies) {
      if (reply.receipt === undefined || reply.total === undefined || reply.total.unknown) {
        known = false;
        break;
      }
      cents += reply.total.knownCents;
    }
    if (known) totalText = formatCents(cents);
  }
  const repliesWord = replyCount === 1 ? "reply" : "replies";
  const sentence = `${count(replyCount)} ${repliesWord} from ${modelText}, ${dateText}.`;
  return {
    replyCount,
    modelText,
    dateText,
    ...(totalText === undefined ? {} : { totalText }),
    sentence,
  };
}

function receiptModelLabel(receipt: Receipt): string {
  return labelFor({ provider: receipt.provider, id: receipt.answeredModel ?? receipt.model });
}

function cachedText(receipt: Receipt): string | undefined {
  const cache = receipt.cache;
  const usage = receipt.usage;
  if (cache !== undefined) {
    if (cache.cachedTokens <= 0) return undefined;
    const pct =
      cache.promptTokens > 0
        ? Math.max(0, Math.min(100, Math.floor((cache.cachedTokens / cache.promptTokens) * 100)))
        : 0;
    return `${pct}%, ${count(cache.cachedTokens)}`;
  }
  const cached = usage?.cacheReadTokens ?? 0;
  if (cached <= 0 || usage === undefined) return undefined;
  const prompt = promptTokensForCall(receipt.provider, usage);
  const pct =
    prompt > 0 ? Math.max(0, Math.min(100, Math.floor((cached / prompt) * 100))) : 0;
  return `${pct}%, ${count(cached)}`;
}

function totalTextFor(receipt: Receipt, total: ReplyTotal): string | undefined {
  if (total.unknown) return undefined;
  if (total.allFree) return "Free";
  const cloud =
    receipt.provider === "ollama-cloud" ||
    (receipt.provider === "ollama" && receipt.ranOn === "ollama-cloud");
  return cloud ? `≈ ${formatEstimateCents(total.knownCents)}` : formatCents(total.knownCents);
}

function receiptFor(
  receipt: Receipt,
  hide: (value: string) => string,
  totalText?: string,
): ExportReceipt {
  const rows: ExportReceiptRow[] = [];
  rows.push({ label: "Model", value: hide(receiptModelLabel(receipt)) });
  const usage = receipt.usage;
  if (usage?.inputTokens !== undefined) {
    rows.push({ label: "Tokens in", value: count(usage.inputTokens) });
  }
  const cached = cachedText(receipt);
  if (cached !== undefined) rows.push({ label: "Cached", value: cached });
  if (usage?.outputTokens !== undefined) {
    rows.push({ label: "Tokens out", value: count(usage.outputTokens) });
  }
  const time = durationText(receipt);
  if (time !== null) rows.push({ label: "Time", value: time });
  return {
    rows,
    ...(totalText === undefined ? {} : { total: hide(totalText) }),
  };
}

function stepLine(call: ToolCall): string {
  const input = call.input;
  const path =
    typeof input.path === "string" && input.path.length > 0 ? baseName(input.path) : "";
  const page =
    typeof input.page === "number" && Number.isInteger(input.page) && input.page > 0
      ? input.page
      : 1;
  switch (call.name) {
    case "read_file":
      return `Read ${path || "a file"}`;
    case "render_page":
      return page > 1
        ? `Looked at ${path || "a page"}, page ${page}`
        : `Looked at ${path || "a page"}`;
    case "fetch_page": {
      const raw =
        call.fetch?.url ?? (typeof input.url === "string" ? input.url : "");
      const host = sourceHost(raw);
      return host.length > 0 ? `Read ${host}` : "Read a link";
    }
    case "list_files":
      return "Listed files";
    case "search_files": {
      const query = typeof input.query === "string" ? input.query : "";
      return query.length > 0 ? `Searched files for ${query}` : "Searched files";
    }
    case "create_file":
      return `Created ${path || "a file"}`;
    case "create_document":
      return `Made ${path || "a document"}`;
    case "edit_file":
      return `Edited ${path || "a file"}`;
    case "replace_file":
      return `Replaced ${path || "a file"}`;
    case "update_about":
      return "Updated the folder instructions";
    case "remember":
      return "Saved a memory";
    case "recall":
      return "Looked up notes";
    case "save_note": {
      const title = typeof input.title === "string" ? input.title.trim() : "";
      return title.length > 0 ? `Saved the note ${title}` : "Saved a note";
    }
    case "load_skill": {
      const file =
        typeof input.file === "string" && input.file.length > 0 ? baseName(input.file) : "";
      const name = typeof input.name === "string" && input.name.length > 0 ? input.name : "";
      return file.length > 0 ? `Read ${file} from ${name}` : `Read the skill ${name}`;
    }
    case "save_skill": {
      const name = typeof input.name === "string" ? input.name : "";
      return name.length > 0 ? `Made the skill ${name}` : "Made a skill";
    }
    case "create_theme": {
      const name = typeof input.name === "string" ? input.name : "";
      return name.length > 0 ? `Made the theme ${name}` : "Made a theme";
    }
    case "delegate":
      return "Sent a helper";
    case WEB_SEARCH_STEP_NAME: {
      const query = typeof input.query === "string" ? input.query : "";
      return query.length > 0 ? `Searched the web for ${query}` : "Searched the web";
    }
    default:
      if (call.mcp !== undefined) {
        return `Used ${call.mcp.tool} from ${call.mcp.server}`;
      }
      if (call.state === "error") {
        return `${toolLabel(call.name, input)}: ${stepState(call)}`;
      }
      if (call.state === "denied") return `${toolLabel(call.name, input)}: denied`;
      return `${toolLabel(call.name, input)}`;
  }
}

function imageDataUrl(
  data: ExportImageData | null | undefined,
): string | undefined {
  if (data === null || data === undefined) return undefined;
  if (!IMAGE_MEDIA_TYPES.has(data.mediaType)) return undefined;
  const base64 = data.base64.replace(/\s+/g, "");
  if (base64.length === 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return undefined;
  return `data:${data.mediaType};base64,${base64}`;
}

export function resolveExportThreadId(chat: Pick<ChatFile, "threads">, requested?: string): string {
  const threads = chat.threads;
  const main = threads[0];
  if (requested !== undefined) {
    const found = threads.find((thread) => thread.id === requested);
    if (found !== undefined && found.helperOf === undefined) return found.id;
  }
  return main?.id ?? "main";
}

export function buildExportData(input: {
  chat: Pick<ChatFile, "title" | "messages" | "receipts" | "threads"> &
    Partial<Pick<ChatFile, "summaries">>;
  threadId?: string;
  switches: ExportSwitches;
  images?: Readonly<Record<string, ExportImageData | null | undefined>>;
}): ExportResult {
  const { chat, switches } = input;
  const chatFile = chat as ChatFile;
  const threadId = resolveExportThreadId(chatFile, input.threadId);
  const path = threadPath(chatFile, threadId);
  const thread = chatFile.threads.find((item) => item.id === threadId);
  const fallbackModel: ModelRef =
    thread?.model ?? chatFile.threads[0]?.model ?? { provider: "demo", id: "grapple-demo" };
  let hiddenKeys = 0;
  const hide = (value: string): string => {
    const result = hideKeys(value);
    hiddenKeys += result.count;
    return result.text;
  };

  const entries: ExportEntry[] = [];
  const replies: Array<{
    createdAt: string;
    model: ModelRef;
    receipt?: Receipt;
    total?: ReplyTotal;
  }> = [];

  for (const message of path) {
    const receipt =
      message.receiptId === undefined ? undefined : chat.receipts[message.receiptId];
    if (message.role === "user") {
      const attachments: ExportAttachment[] = [];
      for (const image of message.images ?? []) {
        const name = hide(image.name);
        const dataUrl = switches.images
          ? imageDataUrl(input.images?.[image.sha256])
          : undefined;
        attachments.push({
          kind: "image",
          name,
          ...(dataUrl === undefined ? {} : { dataUrl }),
        });
      }
      for (const file of message.files ?? []) {
        attachments.push({ kind: "file", name: hide(file.name) });
      }
      const text = hide(message.text);
      if (text.length > 0 || attachments.length > 0) {
        entries.push({ kind: "user", text, attachments });
      }
      continue;
    }
    const rounds: readonly ToolRound[] = message.rounds ?? [];
    const rawReply = replyCopyText(message, rounds);
    if (rawReply.trim().length === 0) continue;
    const withMarks = insertCitationMarks(rawReply, message.citations ?? []);
    const plainMarks = withMarks.replace(/\[(\d+)\]\(grapple-cite:\1\)/g, "[$1]");
    const markdown = hide(plainMarks);
    const steps: string[] = [];
    if (switches.steps) {
      for (const round of rounds) {
        for (const call of round.calls) {
          steps.push(hide(stepLine(call)));
        }
      }
    }
    const sources: ExportSource[] = (message.sources ?? []).map((source, index) => ({
      number: index + 1,
      url: hide(source.url),
      ...(source.title === undefined || source.title.length === 0
        ? {}
        : { title: hide(source.title) }),
    }));
    const model = modelFor(receipt, fallbackModel);
    const parts = replyPartsForChat(chatFile, message);
    const total =
      receipt === undefined
        ? undefined
        : replyTotal({
            receipt,
            helpers: parts.helpers,
            naming: parts.naming,
            summary: parts.summary,
            extra: parts.extra,
          });
    replies.push({
      createdAt: message.createdAt,
      model,
      ...(receipt === undefined ? {} : { receipt }),
      ...(total === undefined ? {} : { total }),
    });
    const totalText =
      receipt === undefined || total === undefined
        ? undefined
        : totalTextFor(receipt, total);
    const entry: ExportReplyEntry = {
      kind: "reply",
      markdown,
      steps,
      sources,
      ...(switches.receipts && receipt !== undefined
        ? { receipt: receiptFor(receipt, hide, totalText) }
        : {}),
    };
    entries.push(entry);
  }

  const header = headerFor({ replies, receiptsOn: switches.receipts });
  return {
    data: {
      title: hide(chat.title),
      switches,
      header,
      entries,
    },
    hiddenKeys,
  };
}
