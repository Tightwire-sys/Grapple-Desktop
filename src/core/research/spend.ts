import {
  RESEARCH_REPORT_ESTIMATE_INPUT_TOKENS,
  RESEARCH_REPORT_MAX_TOKENS,
} from "../config";
import { costFor, receiptCallAsReceipt } from "../cost";
import { threadPath } from "../chat-file";
import type { ChatFile, ChatMessage } from "../chat-file";
import { replyPartsForChat } from "../reply-total";
import { isCloudModelName } from "../ollama-models";
import type { OpenRouterModel } from "../openrouter-models";
import { ANTHROPIC_PRICES } from "../prices/anthropic";
import { DEEPSEEK_PRICES, isDeepSeekPeak } from "../prices/deepseek";
import { OPENAI_LONG_PROMPT_TOKENS, OPENAI_PRICES } from "../prices/openai";
import { OLLAMA_CLOUD_PRICES, ollamaPriceKey } from "../prices/ollama-cloud";
import type { ModelRef, Receipt } from "../types";

export interface SpendCatalog {
  openRouterModels?: readonly OpenRouterModel[];
}

interface Rates {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
}

function ratesFor(model: ModelRef, catalog: SpendCatalog): Rates | null {
  if (model.provider === "demo") return { input: 0, output: 0 };
  if (model.provider === "anthropic") {
    const price = ANTHROPIC_PRICES.models[model.id];
    if (price === undefined) return null;
    const tier = price.upTo100k;
    return {
      input: tier.inputMicroUsdPerMTok,
      output: tier.outputMicroUsdPerMTok,
      cacheRead: tier.cacheReadMicroUsdPerMTok,
      cacheWrite: tier.cacheWriteMicroUsdPerMTok,
    };
  }
  if (model.provider === "deepseek") {
    const price = DEEPSEEK_PRICES.models[model.id];
    if (price === undefined) return null;
    const rates = price.peak;
    return {
      input: rates.cacheMissMicroUsdPerMTok,
      output: rates.outputMicroUsdPerMTok,
      cacheRead: rates.cacheHitMicroUsdPerMTok,
    };
  }
  if (model.provider === "openai") {
    const price = OPENAI_PRICES.models[model.id];
    if (price === undefined) return null;
    return {
      input: price.inputMicroUsdPerMTok,
      output: price.outputMicroUsdPerMTok,
      cacheRead: price.cacheReadMicroUsdPerMTok,
      cacheWrite: price.cacheWriteMicroUsdPerMTok,
    };
  }
  if (model.provider === "openrouter") {
    const entry = catalog.openRouterModels?.find((item) => item.id === model.id);
    if (entry === undefined) return null;
    return {
      input: entry.inUsdPerM * 1_000_000,
      output: entry.outUsdPerM * 1_000_000,
      ...(entry.cacheReadUsdPerM === undefined || entry.cacheReadUsdPerM === null
        ? {}
        : { cacheRead: entry.cacheReadUsdPerM * 1_000_000 }),
      ...(entry.cacheWriteUsdPerM === undefined || entry.cacheWriteUsdPerM === null
        ? {}
        : { cacheWrite: entry.cacheWriteUsdPerM * 1_000_000 }),
    };
  }
  if (model.provider === "ollama") {
    if (!isCloudModelName(model.id)) return { input: 0, output: 0 };
    const key = ollamaPriceKey(model.id);
    const price = key === null ? undefined : OLLAMA_CLOUD_PRICES.models[key];
    if (price === undefined) return null;
    return {
      input: price.standard.inputMicroUsdPerMTok,
      output: price.standard.outputMicroUsdPerMTok,
      cacheRead: price.standard.cachedInputMicroUsdPerMTok,
    };
  }
  if (model.provider === "ollama-cloud") {
    const key = ollamaPriceKey(model.id);
    const price = key === null ? undefined : OLLAMA_CLOUD_PRICES.models[key];
    if (price === undefined) return null;
    return {
      input: price.standard.inputMicroUsdPerMTok,
      output: price.standard.outputMicroUsdPerMTok,
      cacheRead: price.standard.cachedInputMicroUsdPerMTok,
    };
  }
  return null;
}

export type ResearchModelPricing = "free" | "known" | "none";

/** How the limit list treats the chat's model: local is free, unknown price is none. */
export function researchModelPricing(
  model: ModelRef,
  catalog: SpendCatalog = {},
): ResearchModelPricing {
  if (model.provider === "demo") return "free";
  if (model.provider === "ollama" && !isCloudModelName(model.id)) return "free";
  if (model.provider === "anthropic") {
    return ANTHROPIC_PRICES.models[model.id] === undefined ? "none" : "known";
  }
  if (model.provider === "deepseek") {
    return DEEPSEEK_PRICES.models[model.id] === undefined ? "none" : "known";
  }
  if (model.provider === "openai") {
    return OPENAI_PRICES.models[model.id] === undefined ? "none" : "known";
  }
  if (model.provider === "openrouter") {
    return catalog.openRouterModels?.some((item) => item.id === model.id) === true
      ? "known"
      : "none";
  }
  const key = ollamaPriceKey(model.id);
  const known = key !== null && OLLAMA_CLOUD_PRICES.models[key] !== undefined;
  return known ? "known" : "none";
}

/** Estimate cents for tokens when a provider didn't report a cost. */
export function estimateModelCallCents(
  model: ModelRef,
  inputTokens: number,
  outputTokens: number,
  catalog: SpendCatalog = {},
): number | null {
  const rates = ratesFor(model, catalog);
  if (rates === null) return null;
  return (inputTokens * rates.input + outputTokens * rates.output) / 10_000_000_000;
}

export function estimateReceiptCents(
  receipt: Pick<Receipt, "provider" | "model" | "usage" | "startedAt">,
  catalog: SpendCatalog = {},
): number | null {
  const rates = ratesFor({ provider: receipt.provider, id: receipt.model }, catalog);
  if (rates === null) return null;
  const usage = receipt.usage;
  if (usage === undefined || usage.inputTokens === undefined) return null;
  const output = usage.outputTokens ?? 0;
  if (receipt.provider === "deepseek") {
    const price = DEEPSEEK_PRICES.models[receipt.model];
    if (price === undefined) return null;
    const ratesForPeak = isDeepSeekPeak(receipt.startedAt) ? price.peak : price.offPeak;
    const cacheRead = usage.cacheReadTokens ?? 0;
    const cacheMiss =
      usage.cacheMissTokens ?? Math.max(0, usage.inputTokens - cacheRead);
    return (
      (cacheRead * ratesForPeak.cacheHitMicroUsdPerMTok +
        cacheMiss * ratesForPeak.cacheMissMicroUsdPerMTok +
        output * ratesForPeak.outputMicroUsdPerMTok) /
      10_000_000_000
    );
  }
  if (receipt.provider === "openai") {
    const price = OPENAI_PRICES.models[receipt.model];
    if (price === undefined) return null;
    const cacheRead = usage.cacheReadTokens ?? 0;
    const cacheWrite = usage.cacheWriteTokens ?? 0;
    const uncached = Math.max(0, usage.inputTokens - cacheRead - cacheWrite);
    const inputMultiplier = usage.inputTokens > OPENAI_LONG_PROMPT_TOKENS ? 2 : 1;
    const outputFactor = usage.inputTokens > OPENAI_LONG_PROMPT_TOKENS ? 1.5 : 1;
    return (
      (uncached * price.inputMicroUsdPerMTok * inputMultiplier +
        cacheRead * price.cacheReadMicroUsdPerMTok * inputMultiplier +
        cacheWrite * price.cacheWriteMicroUsdPerMTok * inputMultiplier +
        output * price.outputMicroUsdPerMTok * outputFactor) /
      10_000_000_000
    );
  }
  if (receipt.provider === "anthropic") {
    const price = ANTHROPIC_PRICES.models[receipt.model];
    if (price === undefined) return null;
    const cacheRead = usage.cacheReadTokens ?? 0;
    const cacheWrite = usage.cacheWriteTokens ?? 0;
    const totalPrompt = usage.inputTokens + cacheRead + cacheWrite;
    const tier = price.over100k !== undefined && totalPrompt > 100_000 ? price.over100k : price.upTo100k;
    return (
      (usage.inputTokens * tier.inputMicroUsdPerMTok +
        cacheRead * tier.cacheReadMicroUsdPerMTok +
        cacheWrite * tier.cacheWriteMicroUsdPerMTok +
        output * tier.outputMicroUsdPerMTok) /
      10_000_000_000
    );
  }
  if (receipt.provider === "ollama" || receipt.provider === "ollama-cloud") {
    if (receipt.provider === "ollama" && !isCloudModelName(receipt.model)) return 0;
    const key = ollamaPriceKey(receipt.model);
    const price = key === null ? undefined : OLLAMA_CLOUD_PRICES.models[key];
    if (price === undefined) return null;
    const cacheRead = usage.cacheReadTokens ?? 0;
    const uncached = Math.max(0, usage.inputTokens - cacheRead);
    return (
      (uncached * price.standard.inputMicroUsdPerMTok +
        cacheRead * price.standard.cachedInputMicroUsdPerMTok +
        output * price.standard.outputMicroUsdPerMTok) /
      10_000_000_000
    );
  }
  return (usage.inputTokens * rates.input + output * rates.output) / 10_000_000_000;
}

export interface ResearchSpentSummary {
  cents: number;
  atLeast: boolean;
}

function spentForReceipts(
  receipts: readonly Receipt[],
  catalog: SpendCatalog,
): ResearchSpentSummary {
  let cents = 0;
  let atLeast = false;
  const addOne = (receipt: Receipt): void => {
    const cost = costFor(receipt);
    if (cost.kind === "known") cents += cost.cents;
    else if (cost.kind === "free") {
      // Free counts as 0.
    } else {
      atLeast = true;
      const estimate = estimateReceiptCents(receipt, catalog);
      if (estimate !== null) cents += estimate;
    }
  };
  const add = (receipt: Receipt): void => {
    if (receipt.calls !== undefined && receipt.calls.length > 0) {
      for (const call of receipt.calls) addOne(receiptCallAsReceipt(receipt, call));
    } else {
      addOne(receipt);
    }
  };
  for (const receipt of receipts) add(receipt);
  return { cents, atLeast };
}

/** Cents this research reply has already spent: its plan, helpers and earlier tries. */
export function researchSpentForMessage(
  chat: Pick<ChatFile, "threads" | "messages" | "receipts" | "summaries">,
  message: ChatMessage,
  catalog: SpendCatalog = {},
): ResearchSpentSummary {
  const info = message.research;
  if (info === undefined) return { cents: 0, atLeast: false };
  const chatFile = chat as ChatFile;
  const receipts: Receipt[] = [];
  const seen = new Set<string>();
  const addReceipt = (receipt: Receipt | null | undefined): void => {
    if (receipt === null || receipt === undefined || seen.has(receipt.id)) return;
    seen.add(receipt.id);
    receipts.push(receipt);
  };
  const addMessage = (item: ChatMessage): void => {
    if (item.receiptId !== undefined) addReceipt(chatFile.receipts[item.receiptId]);
    const parts = replyPartsForChat(chatFile, item);
    for (const receipt of parts.helpers) addReceipt(receipt);
    if (parts.naming !== null) addReceipt(parts.naming);
    for (const receipt of parts.summary) addReceipt(receipt);
    for (const receipt of parts.extra) addReceipt(receipt);
  };
  addMessage(message);
  // A continued reply carries every earlier reply in the chain back to the one with the plan.
  if (info.planReceiptId === undefined && info.parts.length > 0) {
    const thread = chatFile.threads.find((item) =>
      threadPath(chatFile, item.id).some((entry) => entry.id === message.id),
    );
    const path = thread === undefined ? [] : threadPath(chatFile, thread.id);
    const index = path.findIndex((item) => item.id === message.id);
    if (index > 0) {
      for (let at = index - 1; at >= 0; at -= 1) {
        const earlier = path[at]!;
        if (earlier.role !== "assistant") continue;
        if (earlier.research === undefined) break;
        if (earlier.research.state !== "done") continue;
        addMessage(earlier);
        if (earlier.research.planReceiptId !== undefined) break;
      }
    }
  }
  return spentForReceipts(receipts, catalog);
}

export function researchReportEstimateCents(
  model: ModelRef,
  catalog: SpendCatalog = {},
): number {
  return (
    estimateModelCallCents(
      model,
      RESEARCH_REPORT_ESTIMATE_INPUT_TOKENS,
      RESEARCH_REPORT_MAX_TOKENS,
      catalog,
    ) ?? 0
  );
}

export interface ResearchSpend {
  readonly limitCents: number | null;
  readonly spentCents: number;
  readonly atLeast: boolean;
  readonly limitHit: boolean;
  addCall(partId: string, receipt: Receipt): void;
  setRunning(partId: string, running: boolean): void;
  setWriteNow(): void;
  setPagesAtLimit(): void;
  canContinue(): boolean;
  reservedCents(): number;
}

export function createResearchSpend(input: {
  limitCents: number | null;
  reportEstimateCents: number;
  initialSpentCents?: number;
  initialAtLeast?: boolean;
  catalog?: SpendCatalog;
}): ResearchSpend {
  let spentCents = input.initialSpentCents ?? 0;
  let atLeast = input.initialAtLeast === true;
  let limitHit = false;
  let writeNow = false;
  let pagesAtLimit = false;
  const lastCall = new Map<string, number>();
  const running = new Set<string>();
  const catalog = input.catalog ?? {};

  const reservedCents = (): number => {
    let runningEstimate = 0;
    for (const partId of running) runningEstimate += lastCall.get(partId) ?? 0;
    return spentCents + runningEstimate + input.reportEstimateCents;
  };

  return {
    limitCents: input.limitCents,
    get spentCents() {
      return spentCents;
    },
    get atLeast() {
      return atLeast;
    },
    get limitHit() {
      return limitHit;
    },
    addCall(partId: string, receipt: Receipt): void {
      const cost = costFor(receipt);
      let cents = 0;
      if (cost.kind === "known") cents = cost.cents;
      else if (cost.kind === "free") cents = 0;
      else {
        atLeast = true;
        cents = estimateReceiptCents(receipt, catalog) ?? 0;
      }
      spentCents += cents;
      lastCall.set(partId, cents);
    },
    setRunning(partId: string, isRunning: boolean): void {
      if (isRunning) running.add(partId);
      else {
        running.delete(partId);
        lastCall.delete(partId);
      }
    },
    setWriteNow(): void {
      writeNow = true;
    },
    setPagesAtLimit(): void {
      pagesAtLimit = true;
    },
    canContinue(): boolean {
      if (writeNow || pagesAtLimit) return false;
      if (input.limitCents === null) return true;
      if (reservedCents() >= input.limitCents) {
        limitHit = true;
        return false;
      }
      return true;
    },
    reservedCents,
  };
}
