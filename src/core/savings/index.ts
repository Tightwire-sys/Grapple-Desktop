import { promptTokensForCall } from "../cache";
import { modelPriceAt } from "../openrouter-models";
import type { OpenRouterModel } from "../openrouter-models";
import { ANTHROPIC_PRICES } from "../prices/anthropic";
import { DEEPSEEK_PRICES, isDeepSeekPeak } from "../prices/deepseek";
import { OPENAI_LONG_PROMPT_TOKENS, OPENAI_PRICES } from "../prices/openai";
import { OLLAMA_CLOUD_PRICES, offPeakApplied, ollamaPriceKey } from "../prices/ollama-cloud";
import { receiptCall } from "../receipt";
import type { ChatSummary } from "../chat-file";
import type {
  Receipt,
  ReceiptCall,
  ReceiptSaved,
  ReceiptSavedCache,
  ReceiptSavedCleaned,
  ReceiptSavedSummary,
  ToolCall,
  ToolRound,
  ToolRoundView,
} from "../types";

const UNITS_PER_CENT = 10_000_000_000;
const MICRO_PER_USD = 1_000_000;

interface Rates {
  inputMicro: number;
  cacheReadMicro?: number;
  cacheWriteMicro?: number;
}

function bodyHasCacheControl(body: string): boolean {
  try {
    const parsed: unknown = JSON.parse(body);
    return (
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      Object.prototype.hasOwnProperty.call(parsed, "cache_control")
    );
  } catch {
    return body.includes('"cache_control"');
  }
}

/** Grapple asked for caching only on Claude direct and anthropic/... on OpenRouter. */
export function askedForCache(receipt: Pick<Receipt, "provider" | "model" | "request">): boolean {
  if (receipt.provider === "anthropic") return bodyHasCacheControl(receipt.request.body);
  if (receipt.provider === "openrouter" && receipt.model.startsWith("anthropic/")) {
    return bodyHasCacheControl(receipt.request.body);
  }
  return false;
}

interface PriceOptions {
  openRouterModels?: readonly OpenRouterModel[] | null;
}

function openRouterModel(model: string, options: PriceOptions): OpenRouterModel | undefined {
  return options.openRouterModels?.find((entry) => entry.id === model);
}

function ratesFor(input: {
  provider: Receipt["provider"];
  model: string;
  startedAt: string;
  promptTokens: number;
  options: PriceOptions;
}): Rates | null {
  const { provider, model, startedAt, promptTokens, options } = input;
  if (provider === "anthropic") {
    const price = ANTHROPIC_PRICES.models[model];
    if (!price) return null;
    const tier = price.over100k && promptTokens > 100_000 ? price.over100k : price.upTo100k;
    return {
      inputMicro: tier.inputMicroUsdPerMTok,
      cacheReadMicro: tier.cacheReadMicroUsdPerMTok,
      cacheWriteMicro: tier.cacheWriteMicroUsdPerMTok,
    };
  }
  if (provider === "deepseek") {
    const price = DEEPSEEK_PRICES.models[model];
    if (!price) return null;
    const row = isDeepSeekPeak(startedAt) ? price.peak : price.offPeak;
    return {
      inputMicro: row.cacheMissMicroUsdPerMTok,
      cacheReadMicro: row.cacheHitMicroUsdPerMTok,
    };
  }
  if (provider === "openai") {
    const price = OPENAI_PRICES.models[model];
    if (!price) return null;
    const factor = promptTokens > OPENAI_LONG_PROMPT_TOKENS ? 2 : 1;
    return {
      inputMicro: price.inputMicroUsdPerMTok * factor,
      cacheReadMicro: price.cacheReadMicroUsdPerMTok * factor,
      cacheWriteMicro: price.cacheWriteMicroUsdPerMTok * factor,
    };
  }
  if (provider === "openrouter") {
    const listed = openRouterModel(model, options);
    if (!listed) return null;
    const price = modelPriceAt(listed, promptTokens);
    return {
      inputMicro: price.inUsdPerM * MICRO_PER_USD,
      ...(price.cacheReadUsdPerM === null
        ? {}
        : { cacheReadMicro: price.cacheReadUsdPerM * MICRO_PER_USD }),
      cacheWriteMicro:
        (price.cacheWriteUsdPerM ?? price.inUsdPerM) * MICRO_PER_USD,
    };
  }
  if (provider === "ollama" || provider === "ollama-cloud") {
    if (provider === "ollama" && !model.endsWith(":cloud") && !model.endsWith("-cloud")) {
      return { inputMicro: 0, cacheReadMicro: 0 };
    }
    const key = ollamaPriceKey(model);
    const price = key === null ? undefined : OLLAMA_CLOUD_PRICES.models[key];
    if (!price) return null;
    const row =
      offPeakApplied(model, startedAt) && price.offPeak !== undefined
        ? price.offPeak
        : price.standard;
    return {
      inputMicro: row.inputMicroUsdPerMTok,
      cacheReadMicro: row.cachedInputMicroUsdPerMTok,
    };
  }
  if (provider === "demo") return { inputMicro: 0, cacheReadMicro: 0 };
  return null;
}

function callsOf(receipt: Receipt): ReceiptCall[] {
  return receipt.calls !== undefined && receipt.calls.length > 0
    ? receipt.calls
    : [receiptCall(receipt)];
}

function cacheSaved(receipt: Receipt, options: PriceOptions): ReceiptSavedCache | undefined {
  if (!askedForCache(receipt)) return undefined;
  const calls = callsOf(receipt);
  let cached = 0;
  let written = 0;
  let netCents = 0;
  let priceKnown = true;
  for (const call of calls) {
    const usage = call.usage;
    if (usage === undefined) continue;
    const cachedTokens = usage.cacheReadTokens ?? 0;
    const writtenTokens = usage.cacheWriteTokens ?? 0;
    if (cachedTokens === 0 && writtenTokens === 0) continue;
    cached += cachedTokens;
    written += writtenTokens;
    const promptTokens = promptTokensForCall(receipt.provider, usage);
    const rates = ratesFor({
      provider: receipt.provider,
      model: receipt.model,
      startedAt: call.startedAt,
      promptTokens,
      options,
    });
    if (
      rates === null ||
      rates.cacheReadMicro === undefined ||
      rates.cacheWriteMicro === undefined
    ) {
      priceKnown = false;
      continue;
    }
    netCents +=
      (cachedTokens * (rates.inputMicro - rates.cacheReadMicro) -
        writtenTokens * (rates.cacheWriteMicro - rates.inputMicro)) /
      UNITS_PER_CENT;
  }
  if (cached === 0 && written === 0) return undefined;
  const reused = cached > 0 && (written === 0 || netCents >= 0);
  if (!priceKnown) {
    return { tokens: reused ? cached : written, reused };
  }
  if (reused) {
    return { tokens: cached, reused: true, cents: Math.max(0, netCents) };
  }
  return { tokens: written, reused: false, cents: Math.abs(Math.min(0, netCents)) };
}

function recentCalls(rounds: ReadonlyArray<ToolRound | ToolRoundView> | undefined): ToolCall[] {
  if (rounds === undefined) return [];
  const seen = new Set<string>();
  const out: ToolCall[] = [];
  for (const round of rounds) {
    for (const call of round.calls) {
      if (seen.has(call.id)) continue;
      seen.add(call.id);
      out.push(call as ToolCall);
    }
  }
  return out;
}

function cleanedSaved(
  receipt: Receipt,
  rounds: ReadonlyArray<ToolRound | ToolRoundView> | undefined,
  options: PriceOptions,
): ReceiptSavedCleaned | undefined {
  const calls = recentCalls(rounds);
  let originalTokens = 0;
  let sentTokens = 0;
  let count = 0;
  for (const call of calls) {
    if (call.cleaned === undefined) continue;
    const from = call.cleaned.uncleanedTokens ?? call.cleaned.originalTokens;
    if (from - call.cleaned.sentTokens <= 0) continue;
    count += 1;
    originalTokens += from;
    sentTokens += call.cleaned.sentTokens;
  }
  if (count === 0) return undefined;
  const tokensSaved = originalTokens - sentTokens;
  const callsForReceipt = callsOf(receipt);
  const lastCall = callsForReceipt[callsForReceipt.length - 1];
  const lastUsage = lastCall?.usage ?? receipt.usage;
  const lastPrompt =
    lastUsage === undefined ? 0 : promptTokensForCall(receipt.provider, lastUsage);
  const rates = ratesFor({
    provider: receipt.provider,
    model: receipt.model,
    startedAt: lastCall?.startedAt ?? receipt.startedAt,
    promptTokens: lastPrompt,
    options,
  });
  let rate: number | undefined;
  if (rates !== null) {
    if (askedForCache(receipt) && rates.cacheWriteMicro !== undefined) {
      rate = rates.cacheWriteMicro;
    } else {
      rate = rates.inputMicro;
    }
  }
  const cents =
    rate === undefined ? undefined : (tokensSaved * rate) / UNITS_PER_CENT;
  return {
    originalTokens,
    sentTokens,
    tokensSaved,
    ...(cents === undefined ? {} : { cents }),
  };
}

function summarySaved(
  summary: Pick<ChatSummary, "beforeTokens" | "afterTokens"> | undefined,
): ReceiptSavedSummary | undefined {
  if (summary === undefined) return undefined;
  const tokensSaved = summary.beforeTokens - summary.afterTokens;
  if (tokensSaved <= 0) return undefined;
  return {
    beforeTokens: summary.beforeTokens,
    afterTokens: summary.afterTokens,
    tokensSaved,
  };
}

/** Work out what Grapple saved on one reply. Never changes any charge or total. */
export function computeReceiptSaved(input: {
  receipt: Receipt;
  rounds?: ReadonlyArray<ToolRound | ToolRoundView>;
  summary?: Pick<ChatSummary, "beforeTokens" | "afterTokens">;
  openRouterModels?: readonly OpenRouterModel[] | null;
}): ReceiptSaved | undefined {
  const { receipt, rounds, summary } = input;
  const options: PriceOptions = { openRouterModels: input.openRouterModels };
  const cache = cacheSaved(receipt, options);
  const cleaned = cleanedSaved(receipt, rounds, options);
  const summaryRow = summarySaved(summary);
  if (cache === undefined && cleaned === undefined && summaryRow === undefined) {
    return undefined;
  }
  const cacheCost =
    cache !== undefined && !cache.reused && cache.cents !== undefined ? cache.cents : 0;
  const cacheSaving =
    cache !== undefined && (cache.reused || cache.cents === 0)
      ? (cache.cents ?? 0)
      : cache !== undefined && cache.cents === undefined
        ? 0
        : 0;
  const cleanedCents = cleaned?.cents ?? 0;
  const net = cacheSaving + cleanedCents - cacheCost;
  const hasOtherAmount = cleaned?.cents !== undefined;
  const setUpToSave = cacheCost > 0 && !hasOtherAmount;
  const saved: ReceiptSaved = {
    ...(cache === undefined ? {} : { cache }),
    ...(cleaned === undefined ? {} : { cleaned }),
    ...(summaryRow === undefined ? {} : { summary: summaryRow }),
    ...(setUpToSave ? { setUpToSave: true as const } : {}),
  };
  if (!setUpToSave && net > 0) saved.totalCents = Math.round(net * 1e9) / 1e9;
  return saved;
}
