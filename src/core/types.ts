import type { EffortLevel } from "./effort";
import type { OwnSearchEngine } from "./config";
import type { LinkedFolder } from "./links";
import type { Theme } from "./themes";
import type { ConversationMcp, ReceiptMcp } from "./mcp";
export type { ConversationMcp, ReceiptMcp } from "./mcp";

type Role = "user" | "assistant";

export type ProviderId =
  | "demo"
  | "anthropic"
  | "openai"
  | "deepseek"
  | "openrouter"
  | "ollama"
  | "ollama-cloud";

export type ToolCallState = "done" | "denied" | "error" | "undone";

export interface ToolDiffLine {
  kind: "add" | "del" | "context" | "hunk";
  text: string;
}

export interface ToolDiff {
  lines: ToolDiffLine[];
  additions: number;
  deletions: number;
}

export interface ToolImage {
  mediaType: string;
  base64: string;
}

interface StoredToolImage {
  mediaType: string;
  bytes: number;
}

export interface ToolResult {
  content: string;
  isError: boolean;
  images?: ToolImage[];
  /** Set by MCP and fetch_page results until stored on the ToolCall. */
  cleaned?: CleanedResult;
}

export interface WebFetchInfo {
  url: string;
  bytes: number;
  tokens: number;
  cut?: boolean;
}

export interface WebSearchRequestInfo {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string;
}

export interface WebSearchInfo {
  engine: OwnSearchEngine;
  query: string;
  request: WebSearchRequestInfo;
  results: number;
}

export interface WebFetchResponse {
  url: string;
  status: number;
  contentType: string;
  body: string;
  cut: boolean;
}

export interface OwnSearchResponse {
  status: number;
  body: string;
  request: WebSearchRequestInfo;
}

export type HelperRouteReason = "asked" | "default" | "chat-model" | "asked-unavailable";

interface HelperRouteInfo {
  reason: HelperRouteReason;
  asked?: string;
}

export type HelperRowState = "running" | "done" | "stopped" | "error";

export interface HelperCallInfo {
  threadId: string;
  model: ModelRef;
  route: HelperRouteInfo;
  state: HelperRowState;
  steps: number;
  /** The helper's last tool verb with -ing, while running. */
  lastVerb?: string;
}

export interface ToolCallMcp {
  serverId: string;
  server: string;
  tool: string;
  signature?: string;
  host?: string;
}

export interface CleanedResult {
  /** The original result text, cut at CLEAN_ORIGINAL_MAX_CHARS when cut is set. */
  original: string;
  originalTokens: number;
  /** The tokens that would have been sent without cleaning, after the same length limit. */
  uncleanedTokens?: number;
  sentTokens: number;
  cut?: true;
}

export interface ToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
  rawArguments?: string;
  result: ToolResult;
  state: ToolCallState;
  /** For cleaned MCP results and fetch_page results: what was left out and where it is. */
  cleaned?: CleanedResult;
  undoId?: string;
  /** Stored metadata for rendered tool images; the bytes are re-rendered on replay. */
  images?: StoredToolImage[];
  /** The top-level folder an allowed first write moved this chat into. */
  movedTo?: string;
  /** A delegate call's helper: its thread, model, routing reason and row state. */
  helper?: HelperCallInfo;
  /** fetch_page's final URL, bytes and token estimate. */
  fetch?: WebFetchInfo;
  /** An own-key web search's exact request and result count. */
  webSearch?: WebSearchInfo;
  /** The server and tool a model tool call came from. */
  mcp?: ToolCallMcp;
}

export interface ToolBuild {
  docPath: string;
  format: "docx" | "pdf";
  bytes: Uint8Array;
}

export interface ToolCallView extends Omit<ToolCall, "state"> {
  state: ToolCallState | "pending";
  diff?: ToolDiff;
  build?: ToolBuild;
  replaceWarning?: boolean;
  movesToTrash?: string;
  /** create_theme's validated theme while its card is pending. */
  theme?: Theme;
  /** True when create_theme replaces one of the person's own themes. */
  themeReplace?: boolean;
  /** save_skill's validated fields while its card is pending. */
  skill?: {
    name: string;
    description: string;
    fullText: string;
    replacing: boolean;
  };
}

export interface ToolRound {
  text: string;
  calls: ToolCall[];
}

export interface ToolRoundView {
  text: string;
  calls: ToolCallView[];
}

export type ImageExt = "png" | "jpg" | "gif" | "webp";

export interface SentImage {
  sha256: string;
  ext: ImageExt;
  mediaType: string;
  bytes: number;
  width: number;
  height: number;
}

export interface ImageRef {
  sha256: string;
  ext: ImageExt;
  mediaType: string;
  bytes: number;
  name: string;
  width: number;
  height: number;
  /** Fitted copies already stored, keyed by provider and fit limits. */
  sent?: Record<string, SentImage>;
  /** The chat folder's file for this image, set when it came from or was saved to the library. */
  libraryPath?: string;
  /** Runtime only: pasted images have no file on disk and are not saved to the chat folder. */
  pasted?: boolean;
}

/** An ImageRef with its stored base64 loaded for a request build. Never written to disk. */
export interface LoadedImage extends ImageRef {
  base64: string;
  /** Runtime-only: the original image when this holds a fitted copy. */
  original?: ImageRef;
  /** Runtime-only: provider name shown on a fitted receipt line. */
  fitTo?: string;
}

export interface ReceiptImage {
  sha256: string;
  mediaType: string;
  bytes: number;
  width: number;
  height: number;
  name: string;
  /** The fitted copy actually sent, when the image was fitted. */
  sent?: SentImage;
  fitTo?: string;
}

export type FileExt = "pdf" | "docx" | "txt";
export type FileKind = "pdf" | "docx" | "text";

export interface FileRef {
  sha256: string;
  ext: FileExt;
  name: string;
  bytes: number;
  kind: FileKind;
  pages?: number;
  lines?: number;
  libraryPath?: string;
  /** True when the person denied saving this file to the chat folder on send. */
  notSaved?: boolean;
  /** Runtime only: pasted files have no file on disk and are not saved to the chat folder. */
  pasted?: boolean;
}

/** A FileRef with its stored bytes and extracted text loaded for a request build. Never written to disk. */
export interface LoadedFile extends FileRef {
  base64?: string;
  /** Page-marked text for PDF and Word, or the file's exact text. Runtime only. */
  text?: string;
  hasText?: boolean;
}

export interface ReceiptFile {
  sha256: string;
  ext: FileExt;
  name: string;
  bytes: number;
  kind: FileKind;
  pages?: number;
  lines?: number;
  tokens?: number;
  sentAs: "pdf" | "text";
}

export interface WebSource {
  url: string;
  title?: string;
  citedText?: string;
}

/** A display-only citation mark in a reply's text: a character offset and a 1-based source number. */
export interface CitationMark {
  at: number;
  source: number;
}

export interface ResearchPart {
  id: string;
  question: string;
  state: "waiting" | "running" | "done" | "error" | "unfinished";
  threadId?: string;
  pages: number;
}

export interface ResearchInfo {
  question: string;
  state: "plan" | "running" | "writing" | "done" | "stopped" | "cancelled" | "failed";
  limitCents: number | null;
  hitLimit?: true;
  needsSearch?: true;
  planReceiptId?: string;
  /** Receipts replaced or dropped by Stop, Start again, Try again or a removed question. */
  earlierReceiptIds?: string[];
  parts: ResearchPart[];
}

export interface Message {
  id: string;
  role: Role;
  text: string;
  createdAt: string;
  receiptId?: string;
  /** Deep research plan, progress and report links for this assistant message. */
  research?: ResearchInfo;
  /** Images attached to this message. User messages only in requests. */
  images?: ImageRef[];
  /** Files attached to this message. User messages only in requests. */
  files?: FileRef[];
  /** Tool calls made before the final reply text. */
  rounds?: ToolRound[];
  /** The top-level folder this chat moved into for a sent attachment. */
  movedTo?: string;
  /** The naming receipt folded into this first reply. */
  namingReceiptId?: string;
  /** The title before an automatic naming rename, and the name it gave. */
  namedFrom?: string;
  namedTo?: string;
  /** DeepSeek's reasoning_content for this reply, kept for tool follow-ups and the receipt. */
  reasoning?: string;
  /** The stored local-time line (old "Now: ..." or new bracketed form) for this message. */
  now?: string;
  /** Web search sources for this reply, in order of first appearance. */
  sources?: WebSource[];
  /** Display-only citation marks for this message's text. */
  citations?: CitationMark[];
  /** Runtime only: raw Anthropic assistant blocks per round while one reply continues. */
  anthropicReplay?: Array<unknown[] | null>;
  /** Runtime only: OpenAI output items per round while one reply continues. */
  openaiReplay?: Array<unknown[] | null>;
}

export interface ModelRef {
  provider: ProviderId;
  id: string;
}

/** What memory went out on a call: the fact count and the exact prompt text. */
export interface ReceiptMemory {
  facts: number;
  text: string;
}

/** The folder instructions sent on a call: the about.md path and exact prompt text. */
export interface ReceiptAbout {
  path: string;
  text: string;
}

/** Folder instructions that were left out because about.md was over the token limit. */
export interface AboutTooLong {
  path: string;
  tokens: number;
}

/** What the skills list sent on a call: counts and the exact system text. */
export interface ReceiptSkills {
  listed: number;
  cloud: number;
  text: string;
}

export interface ConversationSkill {
  folder: string;
  name: string;
  description: string;
  body: string;
  text: string;
  files: string[];
  scripts: boolean;
  on: boolean;
  problem?: "icloud" | "duplicate" | "no-description";
}

export interface ConversationSkills extends ReceiptSkills {
  skills: ConversationSkill[];
}

export interface ReceiptPrefix {
  memory: "on" | "off" | "none";
  memoryHash: string | null;
  /** Hash of the folder instructions prompt; absent on receipts from before stage 42. */
  aboutHash?: string | null;
  tools: string[];
  /** Hash of the skills list sent; present on new receipts with Tools on. */
  skillsHash?: string | null;
  /** Hash of the MCP tool definitions sent; absent on receipts before stage 86. */
  mcpHash?: string | null;
}

export type CacheCause =
  | "summary"
  | "model"
  | "mcp"
  | "tools"
  | "memory"
  | "about"
  | "skills"
  | "system"
  | "effort"
  | "thinking"
  | "history"
  | "route"
  | "expired";

export interface ReceiptSavedCache {
  /** Tokens reused when reused is true, otherwise tokens stored at the higher write price. */
  tokens: number;
  reused: boolean;
  /** Positive for a saving, absent when no price is known. */
  cents?: number;
}

export interface ReceiptSavedCleaned {
  originalTokens: number;
  sentTokens: number;
  tokensSaved: number;
  /** Estimated saving in cents, absent when no price is known. */
  cents?: number;
}

export interface ReceiptSavedSummary {
  beforeTokens: number;
  afterTokens: number;
  tokensSaved: number;
}

export interface ReceiptSaved {
  /** Net estimated saving in cents, shown only when it is above zero. */
  totalCents?: number;
  /** True when caching cost more and no other row saved money: the heading is Set up to save. */
  setUpToSave?: true;
  cache?: ReceiptSavedCache;
  cleaned?: ReceiptSavedCleaned;
  summary?: ReceiptSavedSummary;
}

export interface ReceiptCache {
  /** Everything the provider read, in all calls of the reply. */
  promptTokens: number;
  cachedTokens: number;
  /** 0 when healthy. */
  readAgainTokens: number;
  state: "ok" | "explained" | "unexplained";
  causes: CacheCause[];
  extraCents?: number;
  gapMinutes?: number;
}

export interface Conversation {
  id: string;
  title: string;
  model: ModelRef;
  /** The thread this send belongs to; receipts record it. */
  threadId?: string;
  /** Ask providers to cache the prompt; naming and asides leave this off. */
  promptCache?: { session: string };
  /** The earlier-messages summary applied to this send, when one applies. */
  summary?: { id: string; upTo: string; text: string; beforeTokens: number; afterTokens: number };
  /** The effort setting for this thread's main reply; absent means Default. */
  effort?: EffortLevel;
  /** Reasoning disabled for this call where the provider allows it (asides and naming). */
  thinkingOff?: boolean;
  /** Per-chat tools. Files and web tools are sent only when this says so. */
  tools?: { files?: boolean; vision?: boolean; web?: boolean; delegate?: boolean };
  /** True for a helper's own read-only tool loop. */
  helper?: true;
  /** A fixed system text for a call that does not use the chat's system text (asides). */
  system?: string;
  /** The folder display name the tools guide names. */
  projectName?: string;
  /** The project's linked folders, for the tools guide. */
  links?: LinkedFolder[];
  /** The memory prompt sent on every call of this reply, when memory is on and has facts. */
  memory?: ReceiptMemory;
  /** The folder instructions prompt sent on every call of this reply. */
  about?: ReceiptAbout;
  /** Folder instructions left out on this reply because they were too long. */
  aboutTooLong?: AboutTooLong;
  /** The skills list sent on this reply, when Tools is on and a skill is on. */
  skills?: ConversationSkills;
  /** The MCP tools sent on this reply, when Tools is on and a server tool is on. */
  mcp?: ConversationMcp;
  /** True when memory is switched off for this chat. */
  memoryOff?: boolean;
  /** The model's own maximum output, when the app knows it (OpenRouter's list). */
  maxOutputTokens?: number;
  messages: Message[];
}

export interface ReceiptRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
}

export interface ReceiptResponse {
  status?: number;
  requestId?: string;
  stopReason?: string;
  /** The stream stopped at the output limit before a tool call finished. */
  toolCallDropped?: boolean;
  error?: { kind: string; message: string };
  /** A failed call keeps the response body as it came back, cut at 2 MB. */
  raw?: string;
  rawTruncated?: boolean;
}

export interface ReceiptUsage {
  inputTokens: number;
  // Unset until the provider reports it. Unknown is never shown as 0.
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheMissTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
  /** OpenRouter's own charge for the call, in credits. One credit is one US dollar. */
  costUsd?: number;
  /** How many web searches the provider ran for this call. */
  webSearchRequests?: number;
}

export interface ReceiptCost {
  estimatedCents?: number;
  actualCents?: number;
  priceFileDate: string;
}

interface ReceiptEstimate {
  priceDate: string;
  offPeak: boolean;
}

export interface ReceiptCall {
  request: ReceiptRequest;
  response: ReceiptResponse;
  usage?: ReceiptUsage;
  cost?: ReceiptCost;
  /** The upstream provider that served this call, when the router says. */
  servedBy?: string;
  startedAt: string;
  finishedAt: string;
}

export type WaitOutcome = "allowed" | "allowed-for-chat" | "denied" | "stopped";

export type ReceiptStep =
  | { kind: "input"; at: string; chars: number; images: number }
  | {
      kind: "call";
      index: number;
      startedAt: string;
      finishedAt?: string;
      inputTokens?: number;
      outputTokens?: number;
      stopReason?: string;
    }
  | {
      kind: "tool";
      callId: string;
      name: string;
      path?: string;
      page?: number;
      reason?: string;
      startedAt: string;
      finishedAt: string;
      state: ToolCallState;
      fetch?: WebFetchInfo;
      webSearch?: WebSearchInfo;
    }
  | {
      kind: "wait";
      callId: string;
      startedAt: string;
      finishedAt: string;
      outcome: WaitOutcome;
    };

export interface Receipt {
  id: string;
  provider: ProviderId;
  model: string;
  /** The chat thread whose path was sent, when the chat has threads. */
  threadId?: string;
  /** How a helper's model was chosen. Set on helper receipts only. */
  route?: HelperRouteInfo;
  /** True for an aside's receipt. It has no thread and counts toward the chat's cost. */
  aside?: boolean;
  /** True for a chat naming receipt. It folds into the first reply's cost. */
  naming?: boolean;
  /** True for a summary call's receipt. It counts in the chat's total and Today. */
  summary?: boolean;
  /** Set on the research plan call's receipt. It counts in the chat's total and Today. */
  research?: "plan";
  /** The summary sent on this reply, when one was used. */
  summaryId?: string;
  /** What Grapple saved on this reply, worked out when the reply is stored. */
  saved?: ReceiptSaved;
  /** Where an Ollama model actually ran. */
  ranOn?: "this-mac" | "ollama-cloud";
  /** Set when an Ollama Cloud cost is an estimate from a dated price file. */
  estimate?: ReceiptEstimate;
  /** An OpenRouter call went through the router. */
  via?: "openrouter";
  /** The upstream provider OpenRouter says served the call, when it says. */
  servedBy?: string;
  /** The model that actually answered, when the router reports one. */
  answeredModel?: string;
  startedAt: string;
  finishedAt?: string;
  request: ReceiptRequest;
  response: ReceiptResponse;
  usage?: ReceiptUsage;
  cost?: ReceiptCost;
  /** The images sent with this call, for the receipt's attachment lines. */
  images?: ReceiptImage[];
  /** The files sent with this call, for the receipt's attachment lines. */
  files?: ReceiptFile[];
  /** The exact memory prompt sent on this call. Absent when no memory was sent. */
  memory?: ReceiptMemory;
  /** The exact folder instructions prompt sent on this call. */
  about?: ReceiptAbout;
  /** Folder instructions left out because about.md was over the limit. */
  aboutTooLong?: AboutTooLong;
  /** The exact skills list sent on this call. */
  skills?: ReceiptSkills;
  /** The MCP tools sent on this call. */
  mcp?: ReceiptMcp;
  /** The date-line value from the user message that started this reply, without its wrapper. */
  time?: string;
  /** What the sent prefix held, for the receipt's Prefix line. */
  prefix?: ReceiptPrefix;
  /** What happened to the prompt cache on this reply, worked out on this Mac. */
  cache?: ReceiptCache;
  /** The model's reasoning text, when the provider streamed one (DeepSeek). */
  reasoning?: string;
  /** Every model call of this reply, in order. Absent for a one-call reply. */
  calls?: ReceiptCall[];
  /** The reply's timeline, recorded as it runs. Absent on receipts from before stage 36. */
  steps?: ReceiptStep[];
  /** Web search sources for the reply, in order of first appearance. */
  sources?: WebSource[];
  /** Display-only citation marks for the reply's final text. */
  citations?: CitationMark[];
}
