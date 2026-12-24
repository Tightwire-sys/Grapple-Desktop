import { threadPath } from "../chat-file";
import type { ChatFile } from "../chat-file";
import {
  CACHE_MIN_FRACTION,
  CACHE_MIN_TOKENS,
  CACHE_TTL_MINUTES,
  OPENAI_CACHE_TTL_MINUTES,
} from "../config";
import { effortFromBody } from "../effort";
import { stableHash } from "../hash";
import { modelPriceAt } from "../openrouter-models";
import type { OpenRouterModel } from "../openrouter-models";
import { ANTHROPIC_PRICES } from "../prices/anthropic";
import { DEEPSEEK_PRICES, isDeepSeekPeak } from "../prices/deepseek";
import { OPENAI_LONG_PROMPT_TOKENS, OPENAI_PRICES } from "../prices/openai";
import { receiptCall } from "../receipt";
import type {
  CacheCause,
  Receipt,
  ReceiptCache,
  ReceiptCall,
  ReceiptPrefix,
  ReceiptUsage,
} from "../types";
import { isRecord } from "../is-record";

export interface CachePriceOptions {
  openRouterModels?: readonly OpenRouterModel[] | null;
}

const CAUSE_ORDER: readonly CacheCause[] = [
  "summary",
  "model",
  "mcp",
  "tools",
  "memory",
  "about",
  "skills",
  "system",
  "effort",
  "thinking",
  "history",
  "route",
  "expired",
];

const UNITS_PER_CENT = 10_000_000_000;

/** The OpenRouter session id: a stable hash of the chat and thread ids, never text. */
export function cacheSessionFor(chatId: string, threadId: string): string {
  return stableHash(`${chatId}:${threadId}`).slice(0, 256);
}

function callsOf(receipt: Receipt): ReceiptCall[] {
  if (receipt.calls !== undefined && receipt.calls.length > 0) return receipt.calls;
  return [receiptCall(receipt)];
}

function hasUsage(call: ReceiptCall): call is ReceiptCall & { usage: ReceiptUsage } {
  return call.usage !== undefined && typeof call.usage.inputTokens === "number";
}

/** The prompt size one call saw, counting cached and written tokens as Anthropic does. */
export function promptTokensForCall(provider: Receipt["provider"], usage: ReceiptUsage): number {
  if (provider === "anthropic") {
    return (
      usage.inputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
    );
  }
  return usage.inputTokens;
}

function usableReceipt(receipt: Receipt): boolean {
  if (receipt.naming === true || receipt.aside === true) return false;
  return (
    receipt.provider === "anthropic" ||
    receipt.provider === "openai" ||
    receipt.provider === "openrouter" ||
    receipt.provider === "deepseek"
  );
}

function openRouterModelFor(
  modelId: string,
  options: CachePriceOptions,
): OpenRouterModel | undefined {
  return options.openRouterModels?.find((model) => model.id === modelId);
}

/** The newest finished reply on this thread, if its receipt has a cache readout. */
export function newestCacheReceipt(chat: ChatFile, threadId: string): Receipt | null {
  const path = threadPath(chat, threadId);
  for (let index = path.length - 1; index >= 0; index -= 1) {
    const message = path[index];
    if (message?.role !== "assistant") continue;
    if (message.receiptId === undefined) continue;
    const receipt = chat.receipts[message.receiptId];
    if (receipt === undefined) continue;
    return receipt.cache === undefined ? null : receipt;
  }
  return null;
}

/** The previous reply on the same thread path that has a call with usage. */
export function previousReceiptWithUsage(
  chat: ChatFile,
  receiptId: string,
): Receipt | undefined {
  const receipt = chat.receipts[receiptId];
  if (!receipt) return undefined;
  const threadId = receipt.threadId ?? chat.threads[0]?.id;
  if (threadId === undefined) return undefined;
  const path = threadPath(chat, threadId);
  const index = path.findIndex((message) => message.receiptId === receiptId);
  if (index === -1) return undefined;
  for (let at = index - 1; at >= 0; at -= 1) {
    const message = path[at];
    if (message?.role !== "assistant" || !message.receiptId) continue;
    const previous = chat.receipts[message.receiptId];
    if (previous && callsOf(previous).some(hasUsage)) return previous;
  }
  return undefined;
}

/** The previous reply before a message that has not been stored with its receipt yet. */
export function previousReceiptWithUsageForMessage(
  chat: ChatFile,
  threadId: string,
  messageId: string,
): Receipt | undefined {
  const path = threadPath(chat, threadId);
  const index = path.findIndex((message) => message.id === messageId);
  const start = index === -1 ? path.length : index;
  for (let at = start - 1; at >= 0; at -= 1) {
    const message = path[at];
    if (message?.role !== "assistant" || !message.receiptId) continue;
    const previous = chat.receipts[message.receiptId];
    if (previous && callsOf(previous).some(hasUsage)) return previous;
  }
  return undefined;
}

function deepEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length &&
      left.every((item, index) => deepEqual(item, right[index]))
    );
  }
  if (isRecord(left) && isRecord(right)) {
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    if (leftKeys.length !== rightKeys.length) return false;
    return leftKeys.every(
      (key) => Object.prototype.hasOwnProperty.call(right, key) && deepEqual(left[key], right[key]),
    );
  }
  return false;
}

function parseBody(body: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(body);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function toolNameOf(tool: unknown): string {
  if (!isRecord(tool)) return "";
  if (typeof tool.name === "string") return tool.name;
  if (isRecord(tool.function) && typeof tool.function.name === "string") return tool.function.name;
  if (typeof tool.type === "string") return tool.type;
  return "";
}

function toolsCause(earlier: Record<string, unknown>, later: Record<string, unknown>): CacheCause | null {
  const before = Array.isArray(earlier.tools) ? earlier.tools : [];
  const after = Array.isArray(later.tools) ? later.tools : [];
  if (before.length === 0 && after.length === 0) return null;
  if (before.length === 0 || after.length === 0) return "tools";
  if (deepEqual(before, after)) return null;
  const beforeMap = new Map<string, unknown>();
  const afterMap = new Map<string, unknown>();
  for (const tool of before) beforeMap.set(toolNameOf(tool), tool);
  for (const tool of after) afterMap.set(toolNameOf(tool), tool);
  const names = new Set([...beforeMap.keys(), ...afterMap.keys()]);
  const changed: string[] = [];
  for (const name of names) {
    if (!deepEqual(beforeMap.get(name), afterMap.get(name))) changed.push(name);
  }
  if (changed.length > 0 && changed.every((name) => name.startsWith("mcp__"))) return "mcp";
  return "tools";
}

function prefixCauses(
  previous: ReceiptPrefix | undefined,
  current: ReceiptPrefix | undefined,
): CacheCause[] {
  if (previous === undefined || current === undefined) return [];
  const causes: CacheCause[] = [];
  if (previous.memoryHash !== current.memoryHash) causes.push("memory");
  if (
    previous.aboutHash !== undefined &&
    current.aboutHash !== undefined &&
    previous.aboutHash !== current.aboutHash
  ) {
    causes.push("about");
  }
  if (
    previous.skillsHash !== undefined &&
    current.skillsHash !== undefined &&
    previous.skillsHash !== current.skillsHash
  ) {
    causes.push("skills");
  }
  return causes;
}

function systemTextOf(body: Record<string, unknown>, provider: Receipt["provider"]): string {
  if (provider === "anthropic") {
    return typeof body.system === "string" ? body.system : "";
  }
  if (provider === "openai") {
    const input = Array.isArray(body.input) ? body.input : [];
    const developer = input.find((item) => isRecord(item) && item.role === "developer");
    if (!isRecord(developer)) return "";
    return typeof developer.content === "string"
      ? developer.content
      : JSON.stringify(developer.content);
  }
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const system = messages.find(
    (message) => isRecord(message) && message.role === "system",
  );
  if (!isRecord(system)) return "";
  return typeof system.content === "string" ? system.content : JSON.stringify(system.content);
}

function messagesWithoutSystem(body: Record<string, unknown>, provider: Receipt["provider"]): unknown[] {
  if (provider === "openai") {
    const input = Array.isArray(body.input) ? body.input : [];
    return input.filter((item) => !(isRecord(item) && item.role === "developer"));
  }
  const messages = Array.isArray(body.messages) ? body.messages : [];
  return messages.filter((message) => !(isRecord(message) && message.role === "system"));
}

function isMessagePrefix(earlier: unknown[], later: unknown[]): boolean {
  if (earlier.length > later.length) return false;
  return earlier.every((message, index) => deepEqual(message, later[index]));
}

const OPENAI_REPLAY_FIELDS = new Set(["id", "status", "annotations"]);

function stripOpenAIReplayFields(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value
      .filter((item) => !(isRecord(item) && item.type === "reasoning"))
      .map(stripOpenAIReplayFields);
  }
  if (!isRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (OPENAI_REPLAY_FIELDS.has(key)) continue;
    out[key] = stripOpenAIReplayFields(item);
  }
  return out;
}

function stripAnthropicThinking(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripAnthropicThinking);
  if (!isRecord(value)) return value;
  if (Array.isArray(value.content)) {
    return {
      ...value,
      content: value.content.filter(
        (block) =>
          !isRecord(block) ||
          (block.type !== "thinking" && block.type !== "redacted_thinking"),
      ),
    };
  }
  return value;
}

/** Earlier messages with the private thinking a stored chat does not keep removed. */
function messagesWithoutPrivateThinking(
  messages: unknown[],
  provider: Receipt["provider"],
): unknown[] {
  if (provider === "anthropic") return messages.map(stripAnthropicThinking);
  if (provider === "openai") return stripOpenAIReplayFields(messages) as unknown[];
  return messages;
}

function orderedCauses(causes: Iterable<CacheCause>): CacheCause[] {
  const set = new Set(causes);
  return CAUSE_ORDER.filter((cause) => set.has(cause));
}

function extraCostForPair(input: {
  provider: Receipt["provider"];
  model: string;
  promptTokens: number;
  startedAt: string;
  readAgain: number;
  options: CachePriceOptions;
}): number | undefined {
  const { provider, model, promptTokens, startedAt, readAgain, options } = input;
  if (provider === "anthropic") {
    const price = ANTHROPIC_PRICES.models[model];
    if (!price) return undefined;
    const tier = price.over100k && promptTokens > 100_000 ? price.over100k : price.upTo100k;
    const diff = tier.cacheWriteMicroUsdPerMTok - tier.cacheReadMicroUsdPerMTok;
    return (readAgain * diff) / UNITS_PER_CENT;
  }
  if (provider === "deepseek") {
    const price = DEEPSEEK_PRICES.models[model];
    if (!price) return undefined;
    const rates = isDeepSeekPeak(startedAt) ? price.peak : price.offPeak;
    const diff = rates.cacheMissMicroUsdPerMTok - rates.cacheHitMicroUsdPerMTok;
    return (readAgain * diff) / UNITS_PER_CENT;
  }
  if (provider === "openai") {
    const price = OPENAI_PRICES.models[model];
    if (!price) return undefined;
    const factor = promptTokens > OPENAI_LONG_PROMPT_TOKENS ? 2 : 1;
    const diff =
      (price.cacheWriteMicroUsdPerMTok - price.cacheReadMicroUsdPerMTok) * factor;
    return (readAgain * diff) / UNITS_PER_CENT;
  }
  if (provider === "openrouter") {
    const listed = openRouterModelFor(model, options);
    if (!listed) return undefined;
    const price = modelPriceAt(listed, promptTokens);
    if (typeof price.cacheReadUsdPerM !== "number") return undefined;
    const paid = price.cacheWriteUsdPerM ?? price.inUsdPerM;
    // Prices are USD per million tokens; cents = tokens × USD/M ÷ 10,000.
    return (readAgain * (paid - price.cacheReadUsdPerM)) / 10_000;
  }
  return undefined;
}

interface ComparedPair {
  readAgain: number;
  causes: CacheCause[];
  gapMinutes?: number;
  extraCents?: number;
  extraCostKnown: boolean;
}

function comparePair(input: {
  provider: Receipt["provider"];
  model: string;
  earlierProvider: Receipt["provider"];
  earlierModel: string;
  previousReceipt: Receipt | undefined;
  receipt: Receipt;
  earlier: ReceiptCall & { usage: ReceiptUsage };
  later: ReceiptCall & { usage: ReceiptUsage };
  withinReply: boolean;
  options: CachePriceOptions;
}): ComparedPair | null {
  const {
    provider,
    model,
    earlierProvider,
    earlierModel,
    previousReceipt,
    receipt,
    earlier,
    later,
    withinReply,
    options,
  } = input;
  const earlierPrompt = promptTokensForCall(earlierProvider, earlier.usage);
  const laterPrompt = promptTokensForCall(provider, later.usage);
  const expected = Math.min(earlierPrompt, laterPrompt);
  const cached = later.usage.cacheReadTokens ?? 0;
  const readAgain = Math.max(0, expected - cached);
  const healthy =
    readAgain < CACHE_MIN_TOKENS || readAgain < expected * CACHE_MIN_FRACTION;
  if (healthy) {
    return { readAgain: 0, causes: [], extraCostKnown: true };
  }

  const providerChanged = earlierProvider !== provider;
  const causes: CacheCause[] = [];
  if (!withinReply && (earlierProvider !== provider || earlierModel !== model)) {
    causes.push("model");
  }
  const prefixChanges = withinReply
    ? []
    : prefixCauses(previousReceipt?.prefix, receipt.prefix);
  causes.push(...prefixChanges);

  // A provider writes the same content in its own form, so bodies are only compared
  // when both calls went to the same provider.
  if (!providerChanged) {
    const earlierBody = parseBody(earlier.request.body);
    const laterBody = parseBody(later.request.body);
    if (earlierBody === null || laterBody === null) return null;
    const toolCause = toolsCause(earlierBody, laterBody);
    if (toolCause !== null) causes.push(toolCause);
    if (
      systemTextOf(earlierBody, provider) !== systemTextOf(laterBody, provider) &&
      !causes.includes("memory") &&
      !causes.includes("about") &&
      !causes.includes("skills")
    ) {
      causes.push("system");
    }
    if (
      effortFromBody(provider, earlier.request.body) !==
      effortFromBody(provider, later.request.body)
    ) {
      causes.push("effort");
    }
    if (
      !isMessagePrefix(
        messagesWithoutSystem(earlierBody, provider),
        messagesWithoutSystem(laterBody, provider),
      )
    ) {
      const earlierHistory = messagesWithoutPrivateThinking(
        messagesWithoutSystem(earlierBody, provider),
        provider,
      );
      const laterHistory = messagesWithoutPrivateThinking(
        messagesWithoutSystem(laterBody, provider),
        provider,
      );
      causes.push(isMessagePrefix(earlierHistory, laterHistory) ? "thinking" : "history");
    }
  }
  if (causes.length === 0) {
    const beforeServed =
      earlier.servedBy ??
      (withinReply ? undefined : previousReceipt?.servedBy);
    const afterServed = later.servedBy ?? receipt.servedBy;
    if (
      beforeServed !== undefined &&
      afterServed !== undefined &&
      beforeServed !== afterServed
    ) {
      causes.push("route");
    }
  }
  let gapMinutes: number | undefined;
  if (causes.length === 0) {
    const beforeStart = Date.parse(earlier.startedAt);
    const afterStart = Date.parse(later.startedAt);
    const ttlMinutes =
      provider === "openai" ? OPENAI_CACHE_TTL_MINUTES : CACHE_TTL_MINUTES;
    if (
      Number.isFinite(beforeStart) &&
      Number.isFinite(afterStart) &&
      afterStart - beforeStart > ttlMinutes * 60_000
    ) {
      gapMinutes = Math.round((afterStart - beforeStart) / 60_000);
      causes.push("expired");
    }
  }
  const extra = extraCostForPair({
    provider,
    model,
    promptTokens: laterPrompt,
    startedAt: later.startedAt,
    readAgain,
    options,
  });
  return {
    readAgain,
    causes: orderedCauses(causes),
    ...(gapMinutes === undefined ? {} : { gapMinutes }),
    ...(extra === undefined ? {} : { extraCents: extra }),
    extraCostKnown: extra !== undefined,
  };
}

/**
 * Works out what happened to the prompt cache on one reply, from the previous
 * receipt on the same thread path, this receipt and the known prices.
 */
export function computeReceiptCache(
  previous: Receipt | undefined,
  receipt: Receipt,
  options: CachePriceOptions = {},
): ReceiptCache | undefined {
  if (!usableReceipt(receipt)) return undefined;
  if (receipt.provider === "openrouter") {
    const listed = openRouterModelFor(receipt.model, options);
    if (!listed) return undefined;
    if (typeof listed.cacheReadUsdPerM !== "number") return undefined;
  }

  const currentCalls = callsOf(receipt);
  const currentUsable = currentCalls.filter(hasUsage);
  if (currentUsable.length === 0) return undefined;

  const previousUsable =
    previous !== undefined ? callsOf(previous).filter(hasUsage) : [];
  if (previousUsable.length === 0 && currentUsable.length === 1) return undefined;

  const pairs: Array<{
    earlier: ReceiptCall & { usage: ReceiptUsage };
    later: ReceiptCall & { usage: ReceiptUsage };
    withinReply: boolean;
    earlierProvider: Receipt["provider"];
    earlierModel: string;
  }> = [];
  if (previousUsable.length > 0) {
    const earlier = previousUsable[previousUsable.length - 1]!;
    const later = currentUsable[0]!;
    if (
      typeof earlier.usage.cacheReadTokens !== "number" ||
      typeof later.usage.cacheReadTokens !== "number"
    ) {
      return undefined;
    }
    pairs.push({
      earlier,
      later,
      withinReply: false,
      earlierProvider: previous?.provider ?? receipt.provider,
      earlierModel: previous?.model ?? receipt.model,
    });
  }
  for (let index = 0; index + 1 < currentUsable.length; index += 1) {
    const earlier = currentUsable[index]!;
    const later = currentUsable[index + 1]!;
    if (
      typeof earlier.usage.cacheReadTokens !== "number" ||
      typeof later.usage.cacheReadTokens !== "number"
    ) {
      return undefined;
    }
    pairs.push({
      earlier,
      later,
      withinReply: true,
      earlierProvider: receipt.provider,
      earlierModel: receipt.model,
    });
  }
  if (pairs.length === 0) return undefined;

  const promptTokens = currentUsable.reduce(
    (sum, call) => sum + promptTokensForCall(receipt.provider, call.usage),
    0,
  );
  const cachedTokens = currentUsable.reduce(
    (sum, call) => sum + (call.usage.cacheReadTokens ?? 0),
    0,
  );

  const compared: ComparedPair[] = [];
  for (const pair of pairs) {
    const result = comparePair({
      provider: receipt.provider,
      model: receipt.model,
      earlierProvider: pair.earlierProvider,
      earlierModel: pair.earlierModel,
      previousReceipt: previous,
      receipt,
      earlier: pair.earlier,
      later: pair.later,
      withinReply: pair.withinReply,
      options,
    });
    if (result !== null) compared.push(result);
  }
  if (compared.length === 0) return undefined;

  const misses = compared.filter((pair) => pair.readAgain > 0);
  const readAgainTokens = misses.reduce((sum, pair) => sum + pair.readAgain, 0);
  const allCauses = orderedCauses(compared.flatMap((pair) => pair.causes));
  const state: ReceiptCache["state"] =
    misses.length === 0
      ? "ok"
      : allCauses.length > 0
        ? "explained"
        : "unexplained";

  const result: ReceiptCache = {
    promptTokens,
    cachedTokens,
    readAgainTokens: state === "ok" ? 0 : readAgainTokens,
    state,
    causes: state === "ok" ? [] : allCauses,
  };

  if (state !== "ok") {
    const expiredGaps = compared
      .map((pair) => pair.gapMinutes)
      .filter((gap): gap is number => gap !== undefined);
    if (expiredGaps.length > 0) {
      result.gapMinutes = Math.max(...expiredGaps);
    }
    if (misses.length > 0 && misses.every((pair) => pair.extraCostKnown)) {
      result.extraCents = misses.reduce((sum, pair) => sum + (pair.extraCents ?? 0), 0);
    }
  }

  const freshSummary =
    receipt.summaryId !== undefined && previous?.summaryId !== receipt.summaryId;
  if (freshSummary) {
    result.state = "explained";
    result.causes = orderedCauses([
      ...allCauses.filter((cause) => cause !== "history"),
      "summary",
    ]);
  }

  return result;
}
