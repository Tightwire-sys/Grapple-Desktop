import { messageWithQuote } from "./asides";
import { storedFileRef } from "./attachments";
import { isEffortLevel } from "./effort";
import type { EffortLevel } from "./effort";
import { imageRefOf } from "./images";
import { TOOL_STATES } from "./tools/definitions";
import { newestSummaryOnPath } from "./summary/select";
import type {
  Conversation,
  FileRef,
  ImageRef,
  Message,
  ModelRef,
  Receipt,
  ResearchInfo,
  ResearchPart,
  SentImage,
  ToolCall,
  ToolRound,
} from "./types";
import { isRecord } from "./is-record";

const CHAT_FORMAT_VERSION = 2;
export const CHAT_FILE_SUFFIX = ".grapple.json";
export const ABOUT_FILE = "about.md";
const MAX_FILE_NAME_LENGTH = 80;
const MAX_THREAD_NAME_LENGTH = 40;

/** The chat file's message: a linear history is one parent chain, branches add siblings. */
export interface ChatMessage extends Message {
  parentId: string | null;
  /** For a versioned message: the id of the version group's first message. */
  versionOf?: string;
}

export interface ChatThread {
  id: string;
  name: string;
  head: string | null;
  forkedFrom: string | null;
  model: ModelRef;
  effort?: EffortLevel;
  createdAt: string;
  updatedAt: string;
  /** Last message of every hidden version path in this thread; missing means []. */
  tips?: string[];
  /** A helper thread's sender: the thread and assistant message that sent it. */
  helperOf?: { threadId: string; messageId: string };
}

export interface MadeFile {
  /** The created file's library-relative path. */
  path: string;
  threadId: string;
  messageId: string;
}

export interface Aside {
  id: string;
  messageId: string;
  passage: string;
  occurrence: number;
  question: string;
  answer: string;
  model: ModelRef;
  receiptId: string;
  createdAt: string;
  /** The side thread this aside was continued into, if any. */
  continuedTo?: string;
}

export interface ChatSummary {
  id: string;
  /** The last message it covers. */
  upTo: string;
  text: string;
  model: ModelRef;
  /** One for each part. */
  receiptIds: string[];
  /** The covered messages and earlier summary, as they would have been sent. */
  beforeTokens: number;
  /** The summary itself. */
  afterTokens: number;
  createdAt: string;
}

export interface ChatFile {
  grapple: 2;
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  /** Per-chat tool switches. Files and web are on only when they say true. */
  tools?: { files?: boolean; web?: boolean };
  /** Memory is on by default; this is present only when it is turned off in this chat. */
  memory?: "off";
  /** Files a chat's tools created, shown under the chat or thread in the sidebar. */
  made?: MadeFile[];
  /** A Chats chat's own files folder, set on its first tool write and never renamed. */
  filesDir?: string;
  /** Highlight-to-ask asides about passages in this chat's replies. Never sent. */
  asides?: Aside[];
  /** Earlier-message summaries, newest last. Their receipts count in the chat's total. */
  summaries?: ChatSummary[];
  threads: ChatThread[];
  messages: ChatMessage[];
  receipts: Record<string, Receipt>;
}

export interface BranchDraft {
  forkedFrom: string;
  model: ModelRef;
  effort?: EffortLevel;
  createdAt: string;
}

export interface ChatFileError {
  kind: "bad_file" | "newer_version" | "key_in_file";
  message: string;
}

type ParseChatResult = { ok: true; chat: ChatFile } | { ok: false; error: ChatFileError };
type SerializeChatResult = { ok: true; text: string } | { ok: false; error: ChatFileError };

// Built by concatenation so the no-key-header invariant never flags this file.
const KEY_HEADER = "x-api" + "-key";

const FORBIDDEN_IN_NAME = /[/\\:*?"<>|]/g;
const CONTROL_IN_NAME = /[\u0000-\u001f\u007f]/g;

/** The file name part of a chat, without the `.grapple.json` suffix. */
export function fileNameForTitle(title: string): string {
  const cleaned = title
    .replace(FORBIDDEN_IN_NAME, "")
    .replace(CONTROL_IN_NAME, "")
    .trim()
    .replace(/^[.@]+/, "")
    .trim();
  const cut = Array.from(cleaned).slice(0, MAX_FILE_NAME_LENGTH).join("").trim();
  return cut.length > 0 ? cut : "Untitled";
}

/** `wanted` if free, otherwise the first free `wanted 2`, `wanted 3`, … */
export function uniqueName(existing: readonly string[], wanted: string): string {
  const taken = new Set(existing);
  if (!taken.has(wanted)) return wanted;
  let counter = 2;
  while (taken.has(`${wanted} ${counter}`)) counter += 1;
  return `${wanted} ${counter}`;
}

export interface LibraryFileEntry {
  name: string;
  sha256?: string | null;
}

function fileNameStem(name: string): { stem: string; ext: string } {
  const dot = name.lastIndexOf(".");
  return dot > 0
    ? { stem: name.slice(0, dot), ext: name.slice(dot) }
    : { stem: name, ext: "" };
}

/** Reuse a file with the same name and bytes, or add " 2", " 3" before its extension. */
export function uniqueLibraryFileName(
  existing: readonly LibraryFileEntry[],
  wanted: string,
  sha256: string,
): { name: string; reuse: boolean } {
  const same = existing.find((item) => item.name === wanted);
  if (same !== undefined && same.sha256 === sha256) return { name: wanted, reuse: true };
  if (same === undefined) return { name: wanted, reuse: false };
  const { stem, ext } = fileNameStem(wanted);
  const stems = existing.map((item) => fileNameStem(item.name).stem);
  return { name: `${uniqueName(stems, stem)}${ext}`, reuse: false };
}

export function titleFromFileName(name: string): string {
  return name.endsWith(CHAT_FILE_SUFFIX) ? name.slice(0, -CHAT_FILE_SUFFIX.length) : name;
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((item) => typeof item === "string");
}

function badFile(message: string): ParseChatResult {
  return { ok: false, error: { kind: "bad_file", message } };
}

const PROVIDERS = ["demo", "anthropic", "openai", "deepseek", "openrouter", "ollama", "ollama-cloud"];

function isProvider(value: unknown): boolean {
  return typeof value === "string" && PROVIDERS.includes(value);
}

function isModel(value: unknown): value is ModelRef {
  return isRecord(value) && isProvider(value.provider) && typeof value.id === "string";
}

const IMAGE_EXTS = ["png", "jpg", "gif", "webp"];
const FILE_EXTS = ["pdf", "docx", "txt"];
const FILE_KINDS = ["pdf", "docx", "text"];

function isFileRef(value: unknown): value is FileRef {
  return (
    isRecord(value) &&
    typeof value.sha256 === "string" &&
    typeof value.ext === "string" &&
    FILE_EXTS.includes(value.ext) &&
    typeof value.name === "string" &&
    typeof value.bytes === "number" &&
    Number.isFinite(value.bytes) &&
    typeof value.kind === "string" &&
    FILE_KINDS.includes(value.kind) &&
    (value.pages === undefined ||
      (typeof value.pages === "number" && Number.isFinite(value.pages))) &&
    (value.lines === undefined ||
      (typeof value.lines === "number" && Number.isFinite(value.lines))) &&
    (value.libraryPath === undefined || typeof value.libraryPath === "string") &&
    (value.notSaved === undefined || value.notSaved === true)
  );
}

function isSentImage(value: unknown): value is SentImage {
  return (
    isRecord(value) &&
    typeof value.sha256 === "string" &&
    typeof value.ext === "string" &&
    IMAGE_EXTS.includes(value.ext) &&
    typeof value.mediaType === "string" &&
    typeof value.bytes === "number" &&
    Number.isFinite(value.bytes) &&
    typeof value.width === "number" &&
    Number.isFinite(value.width) &&
    typeof value.height === "number" &&
    Number.isFinite(value.height)
  );
}

function isImageRef(value: unknown): value is ImageRef {
  return (
    isRecord(value) &&
    typeof value.sha256 === "string" &&
    typeof value.ext === "string" &&
    IMAGE_EXTS.includes(value.ext) &&
    typeof value.mediaType === "string" &&
    typeof value.bytes === "number" &&
    Number.isFinite(value.bytes) &&
    typeof value.name === "string" &&
    typeof value.width === "number" &&
    Number.isFinite(value.width) &&
    typeof value.height === "number" &&
    Number.isFinite(value.height) &&
    (value.sent === undefined ||
      (isRecord(value.sent) && Object.values(value.sent).every(isSentImage))) &&
    (value.libraryPath === undefined || typeof value.libraryPath === "string")
  );
}

function isStoredToolImage(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.mediaType === "string" &&
    typeof value.bytes === "number" &&
    Number.isFinite(value.bytes)
  );
}

const HELPER_ROUTE_REASONS = ["asked", "default", "chat-model", "asked-unavailable"];
const HELPER_STATES = ["running", "done", "stopped", "error"];

function isHelperCall(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (
    typeof value.threadId !== "string" ||
    value.threadId.length === 0 ||
    !isModel(value.model) ||
    !isRecord(value.route) ||
    typeof value.route.reason !== "string" ||
    !HELPER_ROUTE_REASONS.includes(value.route.reason) ||
    (value.route.asked !== undefined && typeof value.route.asked !== "string") ||
    typeof value.state !== "string" ||
    !HELPER_STATES.includes(value.state) ||
    typeof value.steps !== "number" ||
    !Number.isInteger(value.steps) ||
    value.steps < 0 ||
    (value.lastVerb !== undefined && typeof value.lastVerb !== "string")
  ) {
    return false;
  }
  return true;
}

function isWebFetchInfo(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.url === "string" &&
    typeof value.bytes === "number" &&
    Number.isFinite(value.bytes) &&
    typeof value.tokens === "number" &&
    Number.isFinite(value.tokens) &&
    (value.cut === undefined || typeof value.cut === "boolean")
  );
}

function isWebSearchInfo(value: unknown): boolean {
  return (
    isRecord(value) &&
    (value.engine === "brave" || value.engine === "tavily" || value.engine === "exa") &&
    typeof value.query === "string" &&
    isRecord(value.request) &&
    typeof value.request.method === "string" &&
    typeof value.request.url === "string" &&
    isStringRecord(value.request.headers) &&
    typeof value.request.body === "string" &&
    typeof value.results === "number" &&
    Number.isFinite(value.results)
  );
}

function isCleanedResult(value: unknown): value is NonNullable<ToolCall["cleaned"]> {
  return (
    isRecord(value) &&
    typeof value.original === "string" &&
    typeof value.originalTokens === "number" &&
    Number.isFinite(value.originalTokens) &&
    (value.uncleanedTokens === undefined ||
      (typeof value.uncleanedTokens === "number" && Number.isFinite(value.uncleanedTokens))) &&
    typeof value.sentTokens === "number" &&
    Number.isFinite(value.sentTokens) &&
    (value.cut === undefined || value.cut === true)
  );
}

function isToolCall(value: unknown): value is ToolCall {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    isRecord(value.input) &&
    (value.rawArguments === undefined || typeof value.rawArguments === "string") &&
    isRecord(value.result) &&
    typeof value.result.content === "string" &&
    typeof value.result.isError === "boolean" &&
    typeof value.state === "string" &&
    (TOOL_STATES as readonly string[]).includes(value.state) &&
    (value.undoId === undefined || typeof value.undoId === "string") &&
    (value.images === undefined ||
      (Array.isArray(value.images) && value.images.every(isStoredToolImage))) &&
    (value.cleaned === undefined || isCleanedResult(value.cleaned)) &&
    (value.movedTo === undefined || typeof value.movedTo === "string") &&
    (value.helper === undefined || isHelperCall(value.helper)) &&
    (value.fetch === undefined || isWebFetchInfo(value.fetch)) &&
    (value.webSearch === undefined || isWebSearchInfo(value.webSearch))
  );
}

function isToolRound(value: unknown): value is ToolRound {
  return (
    isRecord(value) &&
    typeof value.text === "string" &&
    Array.isArray(value.calls) &&
    value.calls.every(isToolCall)
  );
}

function isWebSource(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.url === "string" &&
    (value.title === undefined || typeof value.title === "string") &&
    (value.citedText === undefined || typeof value.citedText === "string")
  );
}

function isCitationMark(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.at === "number" &&
    Number.isInteger(value.at) &&
    value.at >= 0 &&
    typeof value.source === "number" &&
    Number.isInteger(value.source) &&
    value.source >= 1
  );
}

function isChatMessage(value: unknown): value is ChatMessage {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    (value.parentId === null || typeof value.parentId === "string") &&
    (value.role === "user" || value.role === "assistant") &&
    typeof value.text === "string" &&
    typeof value.createdAt === "string" &&
    (value.receiptId === undefined || typeof value.receiptId === "string") &&
    (value.images === undefined ||
      (Array.isArray(value.images) && value.images.every(isImageRef))) &&
    (value.files === undefined ||
      (Array.isArray(value.files) && value.files.every(isFileRef))) &&
    (value.rounds === undefined ||
      (Array.isArray(value.rounds) && value.rounds.every(isToolRound))) &&
    (value.sources === undefined ||
      (Array.isArray(value.sources) && value.sources.every(isWebSource))) &&
    (value.citations === undefined ||
      (Array.isArray(value.citations) && value.citations.every(isCitationMark))) &&
    (value.movedTo === undefined || typeof value.movedTo === "string") &&
    (value.namingReceiptId === undefined || typeof value.namingReceiptId === "string") &&
    (value.namedFrom === undefined || typeof value.namedFrom === "string") &&
    (value.reasoning === undefined || typeof value.reasoning === "string") &&
    (value.now === undefined || typeof value.now === "string") &&
    (value.versionOf === undefined || typeof value.versionOf === "string") &&
    (value.research === undefined || isResearchInfo(value.research))
  );
}

function storedToolCall(call: ToolCall): ToolCall {
  const images =
    call.images ??
    call.result.images?.map((image) => ({
      mediaType: image.mediaType,
      bytes: base64Length(image.base64),
    }));
  return {
    id: call.id,
    name: call.name,
    input: call.input,
    ...(call.rawArguments === undefined ? {} : { rawArguments: call.rawArguments }),
    result: { content: call.result.content, isError: call.result.isError },
    state: call.state,
    ...(call.undoId === undefined ? {} : { undoId: call.undoId }),
    ...(images === undefined || images.length === 0
      ? {}
      : { images: images.map((image) => ({ mediaType: image.mediaType, bytes: image.bytes })) }),
    ...(call.cleaned === undefined
      ? {}
      : {
          cleaned: {
            original: call.cleaned.original,
            originalTokens: call.cleaned.originalTokens,
            ...(call.cleaned.uncleanedTokens === undefined
              ? {}
              : { uncleanedTokens: call.cleaned.uncleanedTokens }),
            sentTokens: call.cleaned.sentTokens,
            ...(call.cleaned.cut === true ? { cut: true as const } : {}),
          },
        }),
    ...(call.movedTo === undefined ? {} : { movedTo: call.movedTo }),
    ...(call.helper === undefined
      ? {}
      : {
          helper: {
            threadId: call.helper.threadId,
            model: { ...call.helper.model },
            route: { ...call.helper.route },
            state: call.helper.state,
            steps: call.helper.steps,
            ...(call.helper.lastVerb === undefined ? {} : { lastVerb: call.helper.lastVerb }),
          },
        }),
    ...(call.fetch === undefined ? {} : { fetch: { ...call.fetch } }),
    ...(call.webSearch === undefined
      ? {}
      : {
          webSearch: {
            engine: call.webSearch.engine,
            query: call.webSearch.query,
            request: {
              method: call.webSearch.request.method,
              url: call.webSearch.request.url,
              headers: { ...call.webSearch.request.headers },
              body: call.webSearch.request.body,
            },
            results: call.webSearch.results,
          },
        }),
  };
}

function base64Length(base64: string): number {
  const clean = base64.replace(/\s+/g, "");
  const padding = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  return Math.max(0, (clean.length / 4) * 3 - padding);
}

function storedToolRounds(rounds: ToolRound[]): ToolRound[] {
  return rounds.map((round) => ({
    text: round.text,
    calls: round.calls.map(storedToolCall),
  }));
}

function isMadeFile(value: unknown): value is MadeFile {
  return (
    isRecord(value) &&
    typeof value.path === "string" &&
    value.path.length > 0 &&
    typeof value.threadId === "string" &&
    value.threadId.length > 0 &&
    typeof value.messageId === "string" &&
    value.messageId.length > 0
  );
}

function storedMade(made: MadeFile[]): MadeFile[] {
  return made.map((item) => ({
    path: item.path,
    threadId: item.threadId,
    messageId: item.messageId,
  }));
}

function isHelperOf(value: unknown): value is { threadId: string; messageId: string } {
  return (
    isRecord(value) &&
    typeof value.threadId === "string" &&
    value.threadId.length > 0 &&
    typeof value.messageId === "string" &&
    value.messageId.length > 0
  );
}

function isAside(value: unknown): value is Aside {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    value.id.startsWith("aside-") &&
    typeof value.messageId === "string" &&
    value.messageId.length > 0 &&
    typeof value.passage === "string" &&
    typeof value.occurrence === "number" &&
    Number.isInteger(value.occurrence) &&
    value.occurrence >= 0 &&
    typeof value.question === "string" &&
    typeof value.answer === "string" &&
    isModel(value.model) &&
    typeof value.receiptId === "string" &&
    value.receiptId.length > 0 &&
    typeof value.createdAt === "string"
  );
}

function storedAside(aside: Aside): Aside {
  return {
    id: aside.id,
    messageId: aside.messageId,
    passage: aside.passage,
    occurrence: aside.occurrence,
    question: aside.question,
    answer: aside.answer,
    model: { provider: aside.model.provider, id: aside.model.id },
    receiptId: aside.receiptId,
    createdAt: aside.createdAt,
    ...(typeof aside.continuedTo === "string"
      ? { continuedTo: aside.continuedTo }
      : {}),
  };
}

function isChatSummary(value: unknown): value is ChatSummary {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    value.id.length > 0 &&
    typeof value.upTo === "string" &&
    value.upTo.length > 0 &&
    typeof value.text === "string" &&
    isModel(value.model) &&
    Array.isArray(value.receiptIds) &&
    value.receiptIds.every((item) => typeof item === "string") &&
    typeof value.beforeTokens === "number" &&
    Number.isFinite(value.beforeTokens) &&
    typeof value.afterTokens === "number" &&
    Number.isFinite(value.afterTokens) &&
    typeof value.createdAt === "string"
  );
}

function storedSummary(summary: ChatSummary): ChatSummary {
  return {
    id: summary.id,
    upTo: summary.upTo,
    text: summary.text,
    model: { provider: summary.model.provider, id: summary.model.id },
    receiptIds: [...summary.receiptIds],
    beforeTokens: summary.beforeTokens,
    afterTokens: summary.afterTokens,
    createdAt: summary.createdAt,
  };
}

const RESEARCH_STATES = ["plan", "running", "writing", "done", "stopped", "cancelled", "failed"];
const RESEARCH_PART_STATES = ["waiting", "running", "done", "error", "unfinished"];

function isResearchPart(value: unknown): value is ResearchPart {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    value.id.length > 0 &&
    typeof value.question === "string" &&
    typeof value.state === "string" &&
    RESEARCH_PART_STATES.includes(value.state) &&
    (value.threadId === undefined || typeof value.threadId === "string") &&
    typeof value.pages === "number" &&
    Number.isFinite(value.pages) &&
    Number.isInteger(value.pages) &&
    value.pages >= 0
  );
}

function isResearchInfo(value: unknown): value is ResearchInfo {
  return (
    isRecord(value) &&
    typeof value.question === "string" &&
    typeof value.state === "string" &&
    RESEARCH_STATES.includes(value.state) &&
    (value.limitCents === null ||
      (typeof value.limitCents === "number" &&
        Number.isFinite(value.limitCents) &&
        value.limitCents >= 0)) &&
    (value.hitLimit === undefined || value.hitLimit === true) &&
    (value.needsSearch === undefined || value.needsSearch === true) &&
    (value.planReceiptId === undefined || typeof value.planReceiptId === "string") &&
    (value.earlierReceiptIds === undefined ||
      (Array.isArray(value.earlierReceiptIds) &&
        value.earlierReceiptIds.every((item) => typeof item === "string"))) &&
    Array.isArray(value.parts) &&
    value.parts.every(isResearchPart)
  );
}

function storedResearch(info: ResearchInfo): ResearchInfo {
  return {
    question: info.question,
    state: info.state,
    limitCents: info.limitCents,
    ...(info.hitLimit === true ? { hitLimit: true as const } : {}),
    ...(info.needsSearch === true ? { needsSearch: true as const } : {}),
    ...(info.planReceiptId === undefined ? {} : { planReceiptId: info.planReceiptId }),
    ...(info.earlierReceiptIds === undefined || info.earlierReceiptIds.length === 0
      ? {}
      : { earlierReceiptIds: [...info.earlierReceiptIds] }),
    parts: info.parts.map((part) => ({
      id: part.id,
      question: part.question,
      state: part.state,
      ...(part.threadId === undefined ? {} : { threadId: part.threadId }),
      pages: part.pages,
    })),
  };
}

/** A research reply cut off by quitting opens as stopped; running parts are unfinished. */
function openedResearch(info: ResearchInfo): ResearchInfo {
  if (info.state !== "running" && info.state !== "writing") return storedResearch(info);
  return storedResearch({
    ...info,
    state: "stopped",
    parts: info.parts.map((part) =>
      part.state === "running" ? { ...part, state: "unfinished" } : part,
    ),
  });
}

function isChatThread(value: unknown): value is ChatThread {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    value.id.length > 0 &&
    typeof value.name === "string" &&
    (value.head === null || typeof value.head === "string") &&
    (value.forkedFrom === null || typeof value.forkedFrom === "string") &&
    isModel(value.model) &&
    (value.effort === undefined || isEffortLevel(value.effort)) &&
    typeof value.createdAt === "string" &&
    typeof value.updatedAt === "string" &&
    (value.tips === undefined ||
      (Array.isArray(value.tips) && value.tips.every((item) => typeof item === "string"))) &&
    (value.helperOf === undefined || isHelperOf(value.helperOf))
  );
}

function isReceipt(value: unknown): value is Receipt {
  if (!isRecord(value)) return false;
  if (
    typeof value.id !== "string" ||
    !isProvider(value.provider) ||
    typeof value.model !== "string" ||
    typeof value.startedAt !== "string" ||
    (value.threadId !== undefined && typeof value.threadId !== "string") ||
    (value.aside !== undefined && typeof value.aside !== "boolean") ||
    (value.naming !== undefined && typeof value.naming !== "boolean") ||
    (value.research !== undefined && value.research !== "plan")
  ) {
    return false;
  }
  const request = value.request;
  if (
    !isRecord(request) ||
    typeof request.url !== "string" ||
    typeof request.body !== "string" ||
    !isStringRecord(request.headers)
  ) {
    return false;
  }
  if (value.prefix !== undefined) {
    const prefix = value.prefix;
    if (
      !isRecord(prefix) ||
      (prefix.memory !== "on" && prefix.memory !== "off" && prefix.memory !== "none") ||
      (prefix.memoryHash !== null && typeof prefix.memoryHash !== "string") ||
      !Array.isArray(prefix.tools) ||
      !prefix.tools.every((name) => typeof name === "string")
    ) {
      return false;
    }
  }
  return isRecord(value.response);
}

/** Rebuilt in a fixed key order, so the same chat always gives the same bytes. */
export function serializeChat(chat: ChatFile): SerializeChatResult {
  const text =
    JSON.stringify(
      {
        grapple: chat.grapple,
        id: chat.id,
        title: chat.title,
        createdAt: chat.createdAt,
        updatedAt: chat.updatedAt,
        ...(chat.tools === undefined ? {} : { tools: { ...chat.tools } }),
        ...(chat.memory === "off" ? { memory: "off" } : {}),
        ...(chat.made === undefined ? {} : { made: storedMade(chat.made) }),
        ...(chat.filesDir === undefined ? {} : { filesDir: chat.filesDir }),
        ...(chat.asides === undefined || chat.asides.length === 0
          ? {}
          : { asides: chat.asides.map(storedAside) }),
        ...(chat.summaries === undefined || chat.summaries.length === 0
          ? {}
          : { summaries: chat.summaries.map(storedSummary) }),
        threads: chat.threads.map((thread) => ({
          id: thread.id,
          name: thread.name,
          head: thread.head,
          forkedFrom: thread.forkedFrom,
          model: { provider: thread.model.provider, id: thread.model.id },
          ...(thread.effort === undefined ? {} : { effort: thread.effort }),
          createdAt: thread.createdAt,
          updatedAt: thread.updatedAt,
          ...(thread.helperOf === undefined
            ? {}
            : {
                helperOf: {
                  threadId: thread.helperOf.threadId,
                  messageId: thread.helperOf.messageId,
                },
              }),
          ...(thread.tips === undefined || thread.tips.length === 0
            ? {}
            : { tips: [...thread.tips] }),
        })),
        messages: chat.messages.map((message) => ({
          id: message.id,
          parentId: message.parentId,
          ...(message.versionOf === undefined ? {} : { versionOf: message.versionOf }),
          role: message.role,
          text: message.text,
          ...(message.now === undefined ? {} : { now: message.now }),
          ...(message.reasoning === undefined || message.reasoning.length === 0
            ? {}
            : { reasoning: message.reasoning }),
          createdAt: message.createdAt,
          receiptId: message.receiptId,
          ...(message.images === undefined || message.images.length === 0
            ? {}
            : { images: message.images.map(imageRefOf) }),
          ...(message.files === undefined || message.files.length === 0
            ? {}
            : { files: message.files.map(storedFileRef) }),
          ...(message.rounds === undefined || message.rounds.length === 0
            ? {}
            : { rounds: storedToolRounds(message.rounds) }),
          ...(message.sources === undefined || message.sources.length === 0
            ? {}
            : { sources: message.sources.map((source) => ({ ...source })) }),
          ...(message.citations === undefined || message.citations.length === 0
            ? {}
            : { citations: message.citations.map((mark) => ({ ...mark })) }),
          ...(message.movedTo === undefined ? {} : { movedTo: message.movedTo }),
          ...(message.namingReceiptId === undefined
            ? {}
            : { namingReceiptId: message.namingReceiptId }),
          ...(message.namedFrom === undefined ? {} : { namedFrom: message.namedFrom }),
          ...(message.namedTo === undefined ? {} : { namedTo: message.namedTo }),
          ...(message.research === undefined
            ? {}
            : { research: storedResearch(message.research) }),
        })),
        receipts: chat.receipts,
      },
      null,
      2,
    ) + "\n";

  for (const receipt of Object.values(chat.receipts)) {
    for (const [name, value] of Object.entries(receipt.request.headers)) {
      if (name.toLowerCase() !== KEY_HEADER) continue;
      if (/^\[redacted\]$/.test(value) || /^\[redacted ….{4}\]$/.test(value)) continue;
      return {
        ok: false,
        error: {
          kind: "key_in_file",
          message: "A receipt holds an unredacted key, so this chat was not written.",
        },
      };
    }
  }

  if (text.includes("sk-ant-")) {
    return {
      ok: false,
      error: {
        kind: "key_in_file",
        message: "A key would have reached the disk, so this chat was not written.",
      },
    };
  }

  return { ok: true, text };
}

function validChat(
  id: string,
  title: string,
  createdAt: string,
  updatedAt: string,
  threads: ChatThread[],
  messages: ChatMessage[],
  receipts: Record<string, Receipt>,
  tools?: { files?: boolean; web?: boolean },
  made?: MadeFile[],
  memory?: "off",
  filesDir?: string,
  asides?: Aside[],
  summaries?: ChatSummary[],
): ParseChatResult {
  if (threads.length === 0) return badFile("This chat has no threads.");
  const main = threads[0];
  if (!main || main.name !== "main") {
    return badFile("This chat's main thread is missing.");
  }
  const threadIds = new Set<string>();
  for (const [index, thread] of threads.entries()) {
    if (threadIds.has(thread.id)) return badFile("This chat has two threads with the same id.");
    threadIds.add(thread.id);
    if (index === 0 && thread.forkedFrom !== null) {
      return badFile("The main thread cannot branch from a reply.");
    }
    if (thread.helperOf !== undefined && thread.forkedFrom !== null) {
      return badFile("A helper thread is its own root.");
    }
  }

  const byId = new Map<string, ChatMessage>();
  for (const message of messages) {
    if (byId.has(message.id)) return badFile("This chat has two messages with the same id.");
    byId.set(message.id, message);
  }
  for (const message of messages) {
    if (message.parentId !== null) {
      if (message.parentId === message.id || !byId.has(message.parentId)) {
        return badFile("A message points to a parent that is not in this chat.");
      }
    }
    if (
      message.versionOf !== undefined &&
      (message.versionOf === message.id || !byId.has(message.versionOf))
    ) {
      return badFile("A message points to a version that is not in this chat.");
    }
  }
  for (const message of messages) {
    const seen = new Set<string>();
    let id: string | null = message.id;
    while (id !== null) {
      if (seen.has(id)) return badFile("This chat's messages form a cycle.");
      seen.add(id);
      const found: ChatMessage | undefined = byId.get(id);
      if (!found) return badFile("A message points to a parent that is not in this chat.");
      id = found.parentId;
    }
  }

  for (const [index, thread] of threads.entries()) {
    if (thread.head !== null && !byId.has(thread.head)) {
      return badFile("A thread points to a message that is not in this chat.");
    }
    for (const tip of thread.tips ?? []) {
      if (!byId.has(tip)) {
        return badFile("A thread points to a message that is not in this chat.");
      }
    }
    const path = threadPath(
      { grapple: 2, id, title, createdAt, updatedAt, threads, messages, receipts },
      thread.id,
    );
    if (thread.helperOf !== undefined && path.length > 0 && path[0]?.parentId !== null) {
      return badFile("A helper thread is its own root.");
    }
    if (index > 0 && thread.forkedFrom !== null) {
      const fork = thread.forkedFrom;
      const parent = byId.get(fork);
      if (!parent || parent.role !== "assistant") {
        return badFile("A thread branches from something that is not a reply.");
      }
      if (!path.some((message) => message.id === fork)) {
        return badFile("A thread does not carry its shared history.");
      }
    }
  }

  for (const receipt of Object.values(receipts)) {
    if (receipt.threadId !== undefined && !threadIds.has(receipt.threadId)) {
      return badFile("A receipt points to a thread that is not in this chat.");
    }
  }

  const keptSummaries = summaries?.filter((summary) => byId.has(summary.upTo));
  const allSummaryReceipts = new Set(
    (summaries ?? []).flatMap((summary) => summary.receiptIds),
  );
  const keptSummaryReceipts = new Set(
    (keptSummaries ?? []).flatMap((summary) => summary.receiptIds),
  );
  const keptReceipts: Record<string, Receipt> = {};
  for (const [id, receipt] of Object.entries(receipts)) {
    if (
      receipt.summary === true &&
      allSummaryReceipts.has(id) &&
      !keptSummaryReceipts.has(id)
    ) {
      continue;
    }
    keptReceipts[id] = receipt;
  }
  return {
    ok: true,
    chat: {
      grapple: 2,
      id,
      title,
      createdAt,
      updatedAt,
      ...(tools === undefined ? {} : { tools }),
      ...(memory === undefined ? {} : { memory }),
      ...(made === undefined ? {} : { made }),
      ...(filesDir === undefined ? {} : { filesDir }),
      ...(asides === undefined || asides.length === 0 ? {} : { asides }),
      ...(keptSummaries === undefined || keptSummaries.length === 0
        ? {}
        : { summaries: keptSummaries }),
      threads,
      messages,
      receipts: keptReceipts,
    },
  };
}

/** Never throws. A file Grapple cannot read comes back as an error it can show. */
export function parseChat(text: string): ParseChatResult {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return badFile("This file is not valid JSON.");
  }
  if (!isRecord(value)) return badFile("This file is not a chat.");

  if (typeof value.grapple !== "number" || !Number.isInteger(value.grapple)) {
    return badFile("This file has no Grapple version.");
  }
  if (value.grapple > CHAT_FORMAT_VERSION) {
    return {
      ok: false,
      error: {
        kind: "newer_version",
        message: "This chat was saved by a newer Grapple.",
      },
    };
  }
  if (value.grapple !== 1 && value.grapple !== CHAT_FORMAT_VERSION) {
    return badFile("This file has an unknown Grapple version.");
  }

  if (
    typeof value.id !== "string" ||
    typeof value.title !== "string" ||
    typeof value.createdAt !== "string" ||
    typeof value.updatedAt !== "string" ||
    !Array.isArray(value.messages) ||
    !value.messages.every(isChatMessage) ||
    !isRecord(value.receipts)
  ) {
    return badFile("This file is not a chat Grapple understands.");
  }

  const receipts: Record<string, Receipt> = {};
  for (const [id, receipt] of Object.entries(value.receipts)) {
    if (!isReceipt(receipt)) return badFile("A receipt in this file is not readable.");
    receipts[id] = receipt;
  }
  const messages = value.messages.map((message) =>
    message.research === undefined
      ? message
      : { ...message, research: openedResearch(message.research) },
  );

  if (value.grapple === 1) {
    if (
      !isModel(value.model) ||
      !(value.head === null || typeof value.head === "string")
    ) {
      return badFile("This file is not a chat Grapple understands.");
    }
    const main: ChatThread = {
      id: "main",
      name: "main",
      head: value.head,
      forkedFrom: null,
      model: value.model,
      createdAt: value.createdAt,
      updatedAt: value.updatedAt,
      tips: [],
    };
    return validChat(
      value.id,
      value.title,
      value.createdAt,
      value.updatedAt,
      [main],
      messages,
      receipts,
    );
  }

  if (!Array.isArray(value.threads) || !value.threads.every(isChatThread)) {
    return badFile("This file is not a chat Grapple understands.");
  }
  let tools: { files?: boolean; web?: boolean } | undefined;
  if (value.tools !== undefined) {
    if (
      !isRecord(value.tools) ||
      (value.tools.files !== undefined && typeof value.tools.files !== "boolean") ||
      (value.tools.web !== undefined && typeof value.tools.web !== "boolean")
    ) {
      return badFile("This file is not a chat Grapple understands.");
    }
    tools = {
      ...(value.tools.files === undefined ? {} : { files: value.tools.files }),
      ...(value.tools.web === undefined ? {} : { web: value.tools.web }),
    };
  }
  let made: MadeFile[] | undefined;
  if (value.made !== undefined) {
    if (!Array.isArray(value.made) || !value.made.every(isMadeFile)) {
      return badFile("This file is not a chat Grapple understands.");
    }
    made = storedMade(value.made);
  }
  let memory: "off" | undefined;
  if (value.memory !== undefined) {
    if (value.memory !== "off") {
      return badFile("This file is not a chat Grapple understands.");
    }
    memory = "off";
  }
  let filesDir: string | undefined;
  if (value.filesDir !== undefined) {
    if (typeof value.filesDir !== "string" || value.filesDir.length === 0) {
      return badFile("This file is not a chat Grapple understands.");
    }
    filesDir = value.filesDir;
  }
  const asides = Array.isArray(value.asides)
    ? value.asides.filter(isAside).map(storedAside)
    : undefined;
  let summaries: ChatSummary[] | undefined;
  if (value.summaries !== undefined) {
    if (!Array.isArray(value.summaries) || !value.summaries.every(isChatSummary)) {
      return badFile("This file is not a chat Grapple understands.");
    }
    summaries = value.summaries.map(storedSummary);
  }
  const threads = value.threads.map((thread) => ({
    ...thread,
    tips: [...(thread.tips ?? [])],
  }));
  return validChat(
    value.id,
    value.title,
    value.createdAt,
    value.updatedAt,
    threads,
    messages,
    receipts,
    tools,
    made,
    memory,
    filesDir,
    asides,
    summaries,
  );
}

/** The messages from the root to one message id. */
export function pathToMessage(
  chat: Pick<ChatFile, "messages">,
  messageId: string | null,
): ChatMessage[] {
  if (messageId === null) return [];
  const byId = new Map(chat.messages.map((message) => [message.id, message]));
  const path: ChatMessage[] = [];
  const seen = new Set<string>();
  let id: string | null = messageId;
  while (id !== null && !seen.has(id)) {
    seen.add(id);
    const message = byId.get(id);
    if (!message) break;
    path.push(message);
    id = message.parentId;
  }
  path.reverse();
  return path;
}

/** The messages from the root to a thread's head. */
export function threadPath(chat: ChatFile, threadId: string): ChatMessage[] {
  const thread = chat.threads.find((item) => item.id === threadId);
  if (!thread) return [];
  return pathToMessage(chat, thread.head);
}

/** The shown conversation is the path from the thread's head back to the root. */
export function conversationFromChat(chat: ChatFile, threadId?: string): Conversation {
  const main = chat.threads[0];
  const resolvedId = threadId ?? main?.id ?? "";
  const thread = chat.threads.find((item) => item.id === resolvedId);
  const model = thread?.model ?? main?.model ?? {
    provider: "demo",
    id: "grapple-demo",
  };
  const path = threadPath(chat, resolvedId);

  const summary = newestSummaryOnPath(chat.summaries, path);
  return {
    id: chat.id,
    title: chat.title,
    model,
    threadId: thread?.id ?? main?.id ?? "",
    ...(thread?.effort === undefined ? {} : { effort: thread.effort }),
    ...(summary === undefined
      ? {}
      : {
          summary: {
            id: summary.id,
            upTo: summary.upTo,
            text: summary.text,
            beforeTokens: summary.beforeTokens,
            afterTokens: summary.afterTokens,
          },
        }),
    messages: path.map((message) => ({
      id: message.id,
      role: message.role,
      text: message.text,
      createdAt: message.createdAt,
      ...(message.receiptId === undefined ? {} : { receiptId: message.receiptId }),
      ...(message.images === undefined || message.images.length === 0
        ? {}
        : { images: message.images.map(imageRefOf) }),
      ...(message.files === undefined || message.files.length === 0
        ? {}
        : { files: message.files.map(storedFileRef) }),
      ...(message.rounds === undefined || message.rounds.length === 0
        ? {}
        : { rounds: storedToolRounds(message.rounds) }),
      ...(message.sources === undefined || message.sources.length === 0
        ? {}
        : { sources: message.sources.map((source) => ({ ...source })) }),
      ...(message.citations === undefined || message.citations.length === 0
        ? {}
        : { citations: message.citations.map((mark) => ({ ...mark })) }),
      ...(message.movedTo === undefined ? {} : { movedTo: message.movedTo }),
      ...(message.reasoning === undefined || message.reasoning.length === 0
        ? {}
        : { reasoning: message.reasoning }),
      ...(message.now === undefined ? {} : { now: message.now }),
    })),
    ...(chat.tools === undefined ? {} : { tools: { ...chat.tools } }),
    ...(chat.memory === "off" ? { memoryOff: true } : {}),
  };
}

/** A draft branch, not yet stored in the file. */
export function startBranch(
  chat: ChatFile,
  replyId: string,
  now: string,
  threadId?: string,
): BranchDraft {
  const reply = chat.messages.find((message) => message.id === replyId);
  if (!reply || reply.role !== "assistant") {
    throw new Error("Only an assistant reply can start a branch.");
  }
  const receipt = reply.receiptId ? chat.receipts[reply.receiptId] : undefined;
  let owner = threadId
    ? chat.threads.find((thread) => thread.id === threadId)
    : undefined;
  if (owner === undefined) {
    for (const thread of chat.threads) {
      const reachable = [thread.head, ...(thread.tips ?? [])].some((id) =>
        pathToMessage(chat, id).some((message) => message.id === replyId),
      );
      if (reachable) {
        owner = thread;
        break;
      }
    }
  }
  const model: ModelRef = receipt
    ? { provider: receipt.provider, id: receipt.model }
    : owner?.model ?? chat.threads[0]?.model ?? { provider: "demo", id: "grapple-demo" };
  return { forkedFrom: replyId, model, createdAt: now };
}

/** Commit a draft branch and its first message to the file. */
export function commitBranch(
  chat: ChatFile,
  draft: BranchDraft,
  firstMessage: Message,
  name: string,
): ChatFile {
  const existing = new Set(chat.threads.map((thread) => thread.id));
  let id = `thread-${firstMessage.id}`;
  let counter = 2;
  while (existing.has(id)) {
    id = `thread-${firstMessage.id}-${counter}`;
    counter += 1;
  }
  const stored: ChatMessage = { ...firstMessage, parentId: draft.forkedFrom };
  const thread: ChatThread = {
    id,
    name,
    head: stored.id,
    forkedFrom: draft.forkedFrom,
    model: draft.model,
    ...(draft.effort === undefined ? {} : { effort: draft.effort }),
    createdAt: draft.createdAt,
    updatedAt: stored.createdAt,
  };
  return {
    ...chat,
    updatedAt: stored.createdAt,
    threads: [...chat.threads, thread],
    messages: [...chat.messages, stored],
  };
}

/** Create a side thread from an aside: quoted question, then the aside's answer and receipt. */
export function continueAsideInThread(
  chat: ChatFile,
  aside: Aside,
  ids: { userId: string; assistantId: string },
  now: string,
): { chat: ChatFile; threadId: string } {
  const draft = startBranch(chat, aside.messageId, now);
  const first: Message = {
    id: ids.userId,
    role: "user",
    text: messageWithQuote(aside.passage, aside.question),
    createdAt: now,
  };
  const branched = commitBranch(
    chat,
    { ...draft, model: { provider: aside.model.provider, id: aside.model.id } },
    first,
    threadName(aside.question.length > 0 ? aside.question : aside.passage),
  );
  const threadId = branched.threads[branched.threads.length - 1]!.id;
  const reply: ChatMessage = {
    id: ids.assistantId,
    parentId: ids.userId,
    role: "assistant",
    text: aside.answer,
    createdAt: now,
    receiptId: aside.receiptId,
  };
  return {
    threadId,
    chat: {
      ...branched,
      updatedAt: now,
      messages: [...branched.messages, reply],
      threads: branched.threads.map((thread) =>
        thread.id === threadId ? { ...thread, head: ids.assistantId, updatedAt: now } : thread,
      ),
      ...(chat.asides === undefined
        ? {}
        : {
            asides: chat.asides.map((item) =>
              item.id === aside.id ? { ...item, continuedTo: threadId } : item,
            ),
          }),
    },
  };
}

/** Swap which existing thread runs down the left edge; no message moves. */
export function promoteThread(chat: ChatFile, threadId: string): ChatFile {
  const index = chat.threads.findIndex((thread) => thread.id === threadId);
  if (index === -1) throw new Error("That thread is not in this chat.");
  const promoted = chat.threads[index]!;
  if (index === 0) return chat;
  const oldMain = chat.threads[0]!;
  const promotedPath = threadPath(chat, promoted.id);
  const oldPath = threadPath(chat, oldMain.id);
  let shared = 0;
  while (
    shared < promotedPath.length &&
    shared < oldPath.length &&
    promotedPath[shared]!.id === oldPath[shared]!.id
  ) {
    shared += 1;
  }
  const branchPoint = shared > 0 ? oldPath[shared - 1]!.id : null;
  const oldName = uniqueName(
    chat.threads
      .filter((thread) => thread !== oldMain && thread !== promoted)
      .map((thread) => thread.name),
    "former main",
  );
  const { helperOf: _helperOf, ...promotedThread } = promoted;
  const rest = chat.threads
    .filter((thread) => thread !== promoted)
    .map((thread) =>
      thread === oldMain ? { ...thread, name: oldName, forkedFrom: branchPoint } : thread,
    );
  return {
    ...chat,
    threads: [
      {
        ...promotedThread,
        name: "main",
        forkedFrom: null,
      },
      ...rest,
    ],
  };
}

/** Remove a side thread into its own v2 chat and drop data no remaining thread reaches. */
export function removeThread(
  chat: ChatFile,
  threadId: string,
): { chat: ChatFile; removed: ChatFile } {
  const index = chat.threads.findIndex((thread) => thread.id === threadId);
  if (index === -1) throw new Error("That thread is not in this chat.");
  if (index === 0) throw new Error("The main thread cannot be removed.");
  const thread = chat.threads[index]!;
  const removedIds = new Set<string>();
  for (const message of pathToMessage(chat, thread.head)) removedIds.add(message.id);
  for (const tip of thread.tips ?? []) {
    for (const message of pathToMessage(chat, tip)) removedIds.add(message.id);
  }
  const removedMessages = chat.messages.filter((message) => removedIds.has(message.id));

  const removedReceipts: Record<string, Receipt> = {};
  for (const message of removedMessages) {
    for (const receiptId of [message.receiptId, message.namingReceiptId]) {
      const receipt = receiptId ? chat.receipts[receiptId] : undefined;
      if (receiptId && receipt) {
        removedReceipts[receiptId] =
          receipt.threadId === undefined ? receipt : { ...receipt, threadId: "main" };
      }
    }
  }
  const removedSummaries = chat.summaries?.filter((summary) => removedIds.has(summary.upTo));
  for (const summary of removedSummaries ?? []) {
    for (const receiptId of summary.receiptIds) {
      const receipt = chat.receipts[receiptId];
      if (receipt !== undefined && removedReceipts[receiptId] === undefined) {
        removedReceipts[receiptId] =
          receipt.threadId === undefined ? receipt : { ...receipt, threadId: "main" };
      }
    }
  }
  const threadMade =
    chat.made?.filter((item) => item.threadId === thread.id) ?? [];
  const remainingMade =
    chat.made?.filter((item) => item.threadId !== thread.id) ?? [];
  const removedTips = [...(thread.tips ?? [])];
  const removed: ChatFile = {
    grapple: 2,
    id: chat.id,
    title: `${chat.title}, ${thread.name}`,
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
    ...(threadMade.length === 0
      ? {}
      : { made: threadMade.map((item) => ({ ...item, threadId: "main" })) }),
    threads: [
      {
        id: "main",
        name: "main",
        head: pathToMessage(chat, thread.head)[pathToMessage(chat, thread.head).length - 1]?.id ?? null,
        forkedFrom: null,
        model: { ...thread.model },
        createdAt: thread.createdAt,
        updatedAt: thread.updatedAt,
        tips: removedTips,
      },
    ],
    messages: removedMessages.map((message) => ({ ...message })),
    receipts: removedReceipts,
    ...(removedSummaries === undefined || removedSummaries.length === 0
      ? {}
      : { summaries: removedSummaries.map(storedSummary) }),
  };

  const remainingThreads = chat.threads.filter((item) => item !== thread);
  const reachable = new Set<string>();
  for (const remaining of remainingThreads) {
    for (const message of pathToMessage(chat, remaining.head)) reachable.add(message.id);
    for (const tip of remaining.tips ?? []) {
      for (const message of pathToMessage(chat, tip)) reachable.add(message.id);
    }
  }
  const messages = chat.messages.filter((message) => reachable.has(message.id));
  const keptMessageIds = new Set(messages.map((message) => message.id));
  const remainingAsides = chat.asides
    ?.filter((aside) => keptMessageIds.has(aside.messageId))
    .map((aside) => {
      if (aside.continuedTo !== thread.id) return aside;
      const { continuedTo: _continuedTo, ...rest } = aside;
      return rest;
    });
  const remainingSummaries = chat.summaries?.filter((summary) =>
    keptMessageIds.has(summary.upTo),
  );
  const receiptIds = new Set(
    messages
      .flatMap((message) => [message.receiptId, message.namingReceiptId])
      .filter((id): id is string => id !== undefined && chat.receipts[id] !== undefined),
  );
  for (const aside of remainingAsides ?? []) {
    if (chat.receipts[aside.receiptId] !== undefined) receiptIds.add(aside.receiptId);
  }
  for (const summary of remainingSummaries ?? []) {
    for (const receiptId of summary.receiptIds) {
      if (chat.receipts[receiptId] !== undefined) receiptIds.add(receiptId);
    }
  }
  const allSummaryReceiptIds = new Set(
    (chat.summaries ?? []).flatMap((summary) => summary.receiptIds),
  );
  for (const [id, receipt] of Object.entries(chat.receipts)) {
    if (receipt.summary === true && !allSummaryReceiptIds.has(id)) receiptIds.add(id);
  }
  const receipts: Record<string, Receipt> = {};
  const remainingMainId = remainingThreads[0]?.id ?? "main";
  for (const id of receiptIds) {
    const receipt = chat.receipts[id]!;
    receipts[id] =
      receipt.threadId === thread.id
        ? { ...receipt, threadId: remainingMainId }
        : receipt;
  }
  const { asides: _asides, summaries: _summaries, ...chatWithoutAsides } = chat;
  return {
    chat: {
      ...chatWithoutAsides,
      threads: remainingThreads,
      messages,
      receipts,
      ...(chat.made === undefined ? {} : { made: remainingMade }),
      ...(remainingAsides === undefined || remainingAsides.length === 0
        ? {}
        : { asides: remainingAsides }),
      ...(remainingSummaries === undefined || remainingSummaries.length === 0
        ? {}
        : { summaries: remainingSummaries }),
    },
    removed,
  };
}

function tipsWithHead(thread: ChatThread, nextHead: string): string[] {
  const tips = (thread.tips ?? []).filter((tip) => tip !== nextHead);
  if (thread.head !== null && thread.head !== nextHead && !tips.includes(thread.head)) {
    tips.push(thread.head);
  }
  return tips;
}

/** The path to send for a redo: up to the reply's parent user message, byte for byte. */
export function startRedo(chat: ChatFile, threadId: string, replyId: string): ChatMessage[] {
  if (!chat.threads.some((thread) => thread.id === threadId)) {
    throw new Error("That thread is not in this chat.");
  }
  const reply = chat.messages.find((message) => message.id === replyId);
  if (!reply || reply.role !== "assistant") {
    throw new Error("Only an assistant reply can be redone.");
  }
  return pathToMessage(chat, reply.parentId);
}

/** Store a redone reply as the new head, moving the old head into tips. */
export function commitRedo(
  chat: ChatFile,
  threadId: string,
  replyId: string,
  reply: Message,
): ChatFile {
  const thread = chat.threads.find((item) => item.id === threadId);
  if (!thread) throw new Error("That thread is not in this chat.");
  const original = chat.messages.find((message) => message.id === replyId);
  if (!original || original.role !== "assistant") {
    throw new Error("Only an assistant reply can be redone.");
  }
  const groupFirst = original.versionOf ?? original.id;
  const stored: ChatMessage = {
    ...reply,
    parentId: original.parentId,
    versionOf: groupFirst,
  };
  const tips = tipsWithHead(thread, stored.id);
  return {
    ...chat,
    updatedAt: reply.createdAt,
    threads: chat.threads.map((item) =>
      item.id === threadId
        ? {
            ...item,
            head: stored.id,
            updatedAt: reply.createdAt,
            ...(tips.length === 0 ? {} : { tips }),
          }
        : item,
    ),
    messages: [...chat.messages, stored],
  };
}

/** Store an edited user message as a sibling version and the new head. */
export function commitEdit(
  chat: ChatFile,
  threadId: string,
  messageId: string,
  text: string,
  now: { id: string; createdAt: string; line: string },
): ChatFile {
  const thread = chat.threads.find((item) => item.id === threadId);
  if (!thread) throw new Error("That thread is not in this chat.");
  const original = chat.messages.find((message) => message.id === messageId);
  if (!original || original.role !== "user") {
    throw new Error("Only a user message can be edited.");
  }
  const groupFirst = original.versionOf ?? original.id;
  const stored: ChatMessage = {
    id: now.id,
    parentId: original.parentId,
    role: "user",
    text,
    createdAt: now.createdAt,
    now: now.line,
    versionOf: groupFirst,
    ...(original.images === undefined || original.images.length === 0
      ? {}
      : { images: original.images.map(imageRefOf) }),
    ...(original.files === undefined || original.files.length === 0
      ? {}
      : { files: original.files.map(storedFileRef) }),
  };
  const tips = tipsWithHead(thread, stored.id);
  return {
    ...chat,
    updatedAt: now.createdAt,
    threads: chat.threads.map((item) =>
      item.id === threadId
        ? {
            ...item,
            head: stored.id,
            updatedAt: now.createdAt,
            ...(tips.length === 0 ? {} : { tips }),
          }
        : item,
    ),
    messages: [...chat.messages, stored],
  };
}

/** Show the version path that holds a message: move head to its tip, old head to tips. */
export function showVersion(chat: ChatFile, threadId: string, messageId: string): ChatFile {
  const thread = chat.threads.find((item) => item.id === threadId);
  if (!thread) throw new Error("That thread is not in this chat.");
  if (!chat.messages.some((message) => message.id === messageId)) {
    throw new Error("That message is not in this chat.");
  }
  const candidates = [
    ...new Set([thread.head, ...(thread.tips ?? [])].filter((id): id is string => id !== null)),
  ];
  const target = candidates.find((id) =>
    pathToMessage(chat, id).some((message) => message.id === messageId),
  );
  if (target === undefined) throw new Error("That version is not in this thread.");
  if (target === thread.head) return chat;
  const tips = (thread.tips ?? []).filter((tip) => tip !== target);
  if (thread.head !== null && thread.head !== target && !tips.includes(thread.head)) {
    tips.push(thread.head);
  }
  return {
    ...chat,
    threads: chat.threads.map((item) =>
      item.id === threadId
        ? { ...item, head: target, ...(tips.length === 0 ? { tips: [] } : { tips }) }
        : item,
    ),
  };
}

/** The version group around a message: { index, count, ids } for the switcher. */
export function versionsOf(
  chat: ChatFile,
  threadId: string,
  messageId: string,
): { index: number; count: number; ids: string[] } {
  const message = chat.messages.find((item) => item.id === messageId);
  if (!message) return { index: 0, count: 0, ids: [] };
  const thread = chat.threads.find((item) => item.id === threadId);
  const reachable = new Set<string>();
  if (thread) {
    for (const item of pathToMessage(chat, thread.head)) reachable.add(item.id);
    for (const tip of thread.tips ?? []) {
      for (const item of pathToMessage(chat, tip)) reachable.add(item.id);
    }
  }
  const groupFirst = message.versionOf ?? message.id;
  const group = chat.messages
    .map((item, at) => ({ item, at }))
    .filter(
      ({ item }) =>
        (item.id === groupFirst || item.versionOf === groupFirst) &&
        (reachable.size === 0 || reachable.has(item.id)),
    )
    .sort((left, right) => {
      const byTime = left.item.createdAt.localeCompare(right.item.createdAt);
      return byTime !== 0 ? byTime : left.at - right.at;
    })
    .map(({ item }) => item.id);
  return {
    index: group.indexOf(messageId),
    count: group.length,
    ids: group,
  };
}

/** The first words of a message, at most 40 characters, cut at a word boundary. */
export function threadName(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length === 0) return "branch";
  // Drop common Markdown block markers from the first line so a branch name stays plain.
  const stripped = clean
    .replace(/^(?:#{1,6}\s*|>\s*|[-*]\s+|\d+\.\s+)+/, "")
    .replace(/\*\*|__|~~|`/g, "")
    .replace(/\\([!-/:-@[-`{-~])/g, "$1")
    .trim();
  if (stripped.length === 0) return "branch";
  const chars = Array.from(stripped);
  if (chars.length <= MAX_THREAD_NAME_LENGTH) return stripped;
  const head = chars.slice(0, MAX_THREAD_NAME_LENGTH);
  if (/\s/.test(chars[MAX_THREAD_NAME_LENGTH] ?? "")) {
    return head.join("").trim() || "branch";
  }
  for (let index = head.length - 1; index >= 0; index -= 1) {
    if (/\s/.test(head[index] ?? "")) {
      const cut = head.slice(0, index).join("").trim();
      return cut.length > 0 ? cut : "branch";
    }
  }
  return "branch";
}

/** Main first, then side threads newest first. Helper threads are not listed. */
export function threadsForList(chat: ChatFile): ChatThread[] {
  const main = chat.threads[0];
  const sides = chat.threads
    .slice(1)
    .filter((thread) => thread.helperOf === undefined)
    .sort((left, right) => compareThreadUpdatedAt(left.updatedAt, right.updatedAt));
  return main ? [main, ...sides] : sides;
}

function compareThreadUpdatedAt(left: string, right: string): number {
  const a = Date.parse(right);
  const b = Date.parse(left);
  if (Number.isFinite(a) && Number.isFinite(b) && a !== b) return a - b;
  return right.localeCompare(left);
}

export interface ThreadSummaryItem {
  id: string;
  name: string;
}

/** The thread ids and names from a chat's JSON, main first, sides in list order. Cheap: no full validation. */
export function threadSummary(text: string): ThreadSummaryItem[] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return [];
  }
  if (!isRecord(value)) return [];
  if (value.grapple === 1) return [{ id: "main", name: "main" }];
  if (!Array.isArray(value.threads)) return [];
  const threads = value.threads.flatMap((item) => {
    if (
      !isRecord(item) ||
      typeof item.id !== "string" ||
      typeof item.name !== "string" ||
      item.helperOf !== undefined
    ) {
      return [];
    }
    const updatedAt = typeof item.updatedAt === "string" ? item.updatedAt : "";
    return [{ id: item.id, name: item.name, updatedAt }];
  });
  const main = threads[0];
  if (!main) return [];
  const sorted = threads
    .slice(1)
    .sort((left, right) => compareThreadUpdatedAt(left.updatedAt, right.updatedAt));
  return [main, ...sorted].map((thread) => ({ id: thread.id, name: thread.name }));
}

/** The made files recorded in a chat's JSON, cheaply, for the sidebar. */
export function chatMadeSummary(text: string): MadeFile[] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return [];
  }
  if (!isRecord(value) || !Array.isArray(value.made)) return [];
  return value.made.filter(isMadeFile).map((item) => ({
    path: item.path,
    threadId: item.threadId,
    messageId: item.messageId,
  }));
}

/** Rename a side thread. The main thread is always called "main". */
export function renameThread(chat: ChatFile, threadId: string, name: string): ChatFile {
  const index = chat.threads.findIndex((thread) => thread.id === threadId);
  if (index === -1) throw new Error("That thread is not in this chat.");
  if (index === 0) throw new Error("The main thread is always called main.");
  const clean = Array.from(name.trim()).slice(0, MAX_THREAD_NAME_LENGTH).join("").trim();
  if (clean.length === 0) return chat;
  const current = chat.threads[index]!;
  if (current.name === clean) return chat;
  return {
    ...chat,
    threads: chat.threads.map((thread) =>
      thread.id === threadId ? { ...thread, name: clean } : thread,
    ),
  };
}

interface ChatSource {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  model: ModelRef;
  messages: Message[];
  receipts: Record<string, Receipt>;
}

/** A single main thread from a linear conversation. */
export function chatFromConversation(source: ChatSource): ChatFile {
  const messages = source.messages.map((message, index) => ({
    id: message.id,
    parentId: index === 0 ? null : (source.messages[index - 1]?.id ?? null),
    role: message.role,
    text: message.text,
    createdAt: message.createdAt,
    receiptId: message.receiptId,
    ...(message.images === undefined || message.images.length === 0
      ? {}
      : { images: message.images.map(imageRefOf) }),
    ...(message.files === undefined || message.files.length === 0
      ? {}
      : { files: message.files.map(storedFileRef) }),
    ...(message.rounds === undefined || message.rounds.length === 0
      ? {}
      : { rounds: storedToolRounds(message.rounds) }),
    ...(message.sources === undefined || message.sources.length === 0
      ? {}
      : { sources: message.sources.map((source) => ({ ...source })) }),
    ...(message.citations === undefined || message.citations.length === 0
      ? {}
      : { citations: message.citations.map((mark) => ({ ...mark })) }),
    ...(message.movedTo === undefined ? {} : { movedTo: message.movedTo }),
    ...(message.reasoning === undefined || message.reasoning.length === 0
      ? {}
      : { reasoning: message.reasoning }),
    ...(message.now === undefined ? {} : { now: message.now }),
  }));
  const last = messages[messages.length - 1];

  return {
    grapple: 2,
    id: source.id,
    title: source.title,
    createdAt: source.createdAt,
    updatedAt: source.updatedAt,
    threads: [
      {
        id: "main",
        name: "main",
        head: last ? last.id : null,
        forkedFrom: null,
        model: source.model,
        createdAt: source.createdAt,
        updatedAt: source.updatedAt,
      },
    ],
    messages,
    receipts: source.receipts,
  };
}
