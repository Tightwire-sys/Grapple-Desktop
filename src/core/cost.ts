import {
  ANTHROPIC_PDF_MAX_PAGES,
  ANTHROPIC_PDF_PAGE_IMAGE_TOKENS,
  ANTHROPIC_WEB_SEARCH_USD,
  CLAUDE_VISION_TIERS,
  OPENAI_WEB_SEARCH_USD,
  OPENROUTER_SEARCH_ENGINES,
} from "./config";
import type { SearchEngine } from "./config";
import { receiptSearchEngine } from "./web-search";
import { base64ToBytes, imageSize } from "./images";
import { claudeVisionTier, claudeVisualTokens } from "./image-fit";
import { isCloudModelName } from "./ollama-models";
import { ANTHROPIC_PRICES } from "./prices/anthropic";
import type { ModelPrice, PriceTier } from "./prices/anthropic";
import { DEEPSEEK_PRICES, isDeepSeekPeak } from "./prices/deepseek";
import { OPENAI_LONG_PROMPT_TOKENS, OPENAI_PRICES } from "./prices/openai";
import {
  OLLAMA_CLOUD_PRICES,
  offPeakApplied,
  ollamaPriceKey,
} from "./prices/ollama-cloud";
import type {
  FileRef,
  ImageRef,
  Message,
  ProviderId,
  Receipt,
  ReceiptCall,
  ReceiptUsage,
} from "./types";

interface CostLine {
  label: string;
  tokens: number;
  /** USD per million tokens, for display only. */
  ratePerMTokUsd: number;
  /** tokens × the micro-USD rate, in 10⁻¹² USD. Integer. */
  units: number;
  /** units / 10_000_000_000, for display only. */
  cents: number;
}

interface CostWebSearch {
  count: number;
  unitUsd: number;
  cents: number;
  /** Firecrawl's per-result charge, when it has one. */
  perResultUsd?: number;
  /** True when the shown value is a minimum (Firecrawl). */
  from?: boolean;
}

type CostResult =
  | { kind: "free"; reason: "demo" | "this-mac" }
  | {
      kind: "known";
      cents: number;
      approximate: boolean;
      lines: CostLine[];
      priceFileDate: string;
      webSearch?: CostWebSearch;
      /** OpenAI long prompt pricing: every call long, or only some calls long. */
      rateKind?: "long" | "mixed";
    }
  | { kind: "unknown"; reason: string };

const UNITS_PER_CENT = 10_000_000_000;
const MICRO_USD_PER_USD = 1_000_000;

function roundedCents(value: number): number {
  return Math.round(value * 1e9) / 1e9;
}

function webSearchCost(
  receipt: Receipt,
  unitUsd: number,
  engine?: SearchEngine,
): CostWebSearch | undefined {
  const count = receipt.usage?.webSearchRequests ?? 0;
  if (count <= 0) return undefined;
  const perResultUsd =
    engine === undefined ? 0 : OPENROUTER_SEARCH_ENGINES[engine].usdPerResult;
  return {
    count,
    unitUsd,
    cents: roundedCents(count * unitUsd * 100),
    ...(perResultUsd > 0 ? { perResultUsd, from: true } : {}),
  };
}

const INCOMPLETE = "The provider didn't report all token counts, so the cost is unknown.";
const NO_PRICE = "No price is known for this model.";

function line(label: string, tokens: number, microUsdPerMTok: number): CostLine {
  const units = tokens * microUsdPerMTok;
  return {
    label,
    tokens,
    ratePerMTokUsd: microUsdPerMTok / MICRO_USD_PER_USD,
    units,
    cents: units / UNITS_PER_CENT,
  };
}

/** Price one OpenAI call; long prompts multiply input and cache by 2 and output by 1.5. */
type KnownCost = Extract<CostResult, { kind: "known" }>;

function openAICallCost(
  receipt: Receipt,
  call?: ReceiptCall,
): KnownCost | { kind: "unknown"; reason: string } {
  const price = OPENAI_PRICES.models[receipt.model];
  if (!price) return { kind: "unknown", reason: NO_PRICE };
  const usage: Partial<ReceiptUsage> = call?.usage ?? receipt.usage ?? {};
  if (usage.inputTokens === undefined || usage.outputTokens === undefined) {
    return { kind: "unknown", reason: INCOMPLETE };
  }
  const prompt = usage.inputTokens;
  const cacheRead = usage.cacheReadTokens ?? 0;
  const cacheWrite = usage.cacheWriteTokens ?? 0;
  const uncached = Math.max(0, prompt - cacheRead - cacheWrite);
  const long = prompt > OPENAI_LONG_PROMPT_TOKENS;
  const inputFactor = long ? 2 : 1;
  const outputFactor = long ? 1.5 : 1;
  const inputRate = price.inputMicroUsdPerMTok * inputFactor;
  const cacheReadRate = price.cacheReadMicroUsdPerMTok * inputFactor;
  const cacheWriteRate = price.cacheWriteMicroUsdPerMTok * inputFactor;
  const outputRate = price.outputMicroUsdPerMTok * outputFactor;
  const lines: CostLine[] = [line("Input", uncached, inputRate)];
  if (cacheRead > 0) lines.push(line("Cache read", cacheRead, cacheReadRate));
  if (cacheWrite > 0) lines.push(line("Cache write", cacheWrite, cacheWriteRate));
  lines.push(line("Output", usage.outputTokens, outputRate));
  const units = lines.reduce((sum, entry) => sum + entry.units, 0);
  const tokenCents = units / UNITS_PER_CENT;
  const webSearch = webSearchCost(receipt, OPENAI_WEB_SEARCH_USD);
  return {
    kind: "known",
    cents: webSearch === undefined ? tokenCents : roundedCents(tokenCents + webSearch.cents),
    approximate: false,
    lines,
    priceFileDate: OPENAI_PRICES.date,
    ...(webSearch === undefined ? {} : { webSearch }),
    ...(long ? { rateKind: "long" as const } : {}),
  };
}

/** The tier for this request: Haiku's is set per request by the whole prompt length. */
function tierFor(price: ModelPrice, promptTokens: number): PriceTier {
  return price.over100k && promptTokens > 100_000 ? price.over100k : price.upTo100k;
}

export function costFor(receipt: Receipt): CostResult {
  if (receipt.provider === "demo") return { kind: "free", reason: "demo" };

  if (receipt.provider === "openrouter") {
    // Only OpenRouter's own number is shown. A cut-off call has no known cost.
    if (receipt.cost?.actualCents === undefined) {
      return { kind: "unknown", reason: "OpenRouter didn't report a cost for this call." };
    }
    const engine = receiptSearchEngine(receipt);
    const webSearch = webSearchCost(
      receipt,
      OPENROUTER_SEARCH_ENGINES[engine].usdPerSearch,
      engine,
    );
    return {
      kind: "known",
      cents: receipt.cost.actualCents,
      approximate: false,
      lines: [],
      priceFileDate: "OpenRouter",
      ...(webSearch === undefined ? {} : { webSearch }),
    };
  }

  if (receipt.provider === "openai") {
    if (receipt.calls !== undefined && receipt.calls.length > 0) {
      const parts: KnownCost[] = [];
      let longFlags: boolean[] = [];
      for (const call of receipt.calls) {
        if (
          call.usage === undefined &&
          call.response.error !== undefined &&
          call.response.status !== undefined &&
          call.response.status >= 400
        ) {
          continue;
        }
        const part = openAICallCost(receiptCallAsReceipt(receipt, call), call);
        if (part.kind === "unknown") return part;
        parts.push(part);

        longFlags.push((call.usage?.inputTokens ?? 0) > OPENAI_LONG_PROMPT_TOKENS);
      }
      if (parts.length === 0) return { kind: "unknown", reason: INCOMPLETE };
      const allLong = longFlags.length > 0 && longFlags.every(Boolean);
      const mixed = longFlags.some(Boolean) && !allLong;
      const labels = new Map<string, { tokens: number; units: number; rate: number }>();
      let webCount = 0;
      let webCents = 0;
      let webUnitUsd = OPENAI_WEB_SEARCH_USD;
      let webPerResultUsd: number | undefined;
      for (const part of parts) {
        for (const item of part.lines) {
          const current = labels.get(item.label) ?? {
            tokens: 0,
            units: 0,
            rate: item.ratePerMTokUsd,
          };
          current.tokens += item.tokens;
          current.units += item.units;
          labels.set(item.label, current);
        }
        if (part.webSearch !== undefined) {
          webCount += part.webSearch.count;
          webCents += part.webSearch.cents;
          webUnitUsd = part.webSearch.unitUsd;
          webPerResultUsd = part.webSearch.perResultUsd;
        }
      }
      const lines: CostLine[] = [...labels.entries()].map(([label, data]) => ({
        label,
        tokens: data.tokens,
        ratePerMTokUsd: data.rate,
        units: data.units,
        cents: data.units / UNITS_PER_CENT,
      }));
      const tokenCents = lines.reduce((sum, item) => sum + item.cents, 0);
      const webSearch: CostWebSearch | undefined =
        webCount > 0
          ? {
              count: webCount,
              unitUsd: webUnitUsd,
              cents: roundedCents(webCents),
              ...(webPerResultUsd !== undefined && webPerResultUsd > 0
                ? { perResultUsd: webPerResultUsd, from: true }
                : {}),
            }
          : undefined;
      return {
        kind: "known",
        cents: webSearch === undefined ? tokenCents : roundedCents(tokenCents + webSearch.cents),
        approximate: false,
        lines,
        priceFileDate: OPENAI_PRICES.date,
        ...(webSearch === undefined ? {} : { webSearch }),
        ...(mixed ? { rateKind: "mixed" as const } : allLong ? { rateKind: "long" as const } : {}),
      };
    }
    return openAICallCost(receipt);
  }

  if (receipt.provider === "deepseek") {
    const price = DEEPSEEK_PRICES.models[receipt.model];
    if (price === undefined) return { kind: "unknown", reason: NO_PRICE };
    const usage: Partial<ReceiptUsage> = receipt.usage ?? {};
    if (
      usage.inputTokens === undefined ||
      usage.cacheReadTokens === undefined ||
      usage.cacheMissTokens === undefined ||
      usage.outputTokens === undefined
    ) {
      return { kind: "unknown", reason: INCOMPLETE };
    }
    const rates = isDeepSeekPeak(receipt.startedAt) ? price.peak : price.offPeak;
    const lines = [
      line("Cache hit", usage.cacheReadTokens, rates.cacheHitMicroUsdPerMTok),
      line("Cache miss", usage.cacheMissTokens, rates.cacheMissMicroUsdPerMTok),
      line("Output", usage.outputTokens, rates.outputMicroUsdPerMTok),
    ];
    // Integer units only; the single division to cents happens here.
    const units = lines.reduce((sum, entry) => sum + entry.units, 0);
    return {
      kind: "known",
      cents: units / UNITS_PER_CENT,
      approximate: false,
      lines,
      priceFileDate: DEEPSEEK_PRICES.date,
    };
  }

  if (receipt.provider === "ollama" || receipt.provider === "ollama-cloud") {
    if (receipt.provider === "ollama" && receipt.ranOn !== "ollama-cloud") {
      return { kind: "free", reason: "this-mac" };
    }
    const key = ollamaPriceKey(receipt.model);
    const price = key === null ? undefined : OLLAMA_CLOUD_PRICES.models[key];
    if (price === undefined) {
      return { kind: "unknown", reason: "Ollama hasn't listed a price for this model yet." };
    }
    const usage: Partial<ReceiptUsage> = receipt.usage ?? {};
    if (usage.inputTokens === undefined || usage.outputTokens === undefined) {
      return { kind: "unknown", reason: INCOMPLETE };
    }
    const rates =
      offPeakApplied(receipt.model, receipt.startedAt) && price.offPeak !== undefined
        ? price.offPeak
        : price.standard;
    const cached = usage.cacheReadTokens ?? 0;
    const uncached = Math.max(0, usage.inputTokens - cached);
    // Integer units only; the single division to cents happens here.
    const units =
      uncached * rates.inputMicroUsdPerMTok +
      cached * rates.cachedInputMicroUsdPerMTok +
      usage.outputTokens * rates.outputMicroUsdPerMTok;
    return {
      kind: "known",
      cents: units / UNITS_PER_CENT,
      approximate: true,
      lines: [],
      priceFileDate: OLLAMA_CLOUD_PRICES.date,
    };
  }

  const price = ANTHROPIC_PRICES.models[receipt.model];
  if (!price) return { kind: "unknown", reason: NO_PRICE };

  const usage: Partial<ReceiptUsage> = receipt.usage ?? {};
  if (usage.inputTokens === undefined || usage.outputTokens === undefined) {
    return { kind: "unknown", reason: INCOMPLETE };
  }

  const cacheRead = usage.cacheReadTokens ?? 0;
  const cacheWrite = usage.cacheWriteTokens ?? 0;
  const tier = tierFor(price, usage.inputTokens + cacheRead + cacheWrite);

  const lines = [line("Input", usage.inputTokens, tier.inputMicroUsdPerMTok)];
  if (cacheRead > 0) lines.push(line("Cache read", cacheRead, tier.cacheReadMicroUsdPerMTok));
  if (cacheWrite > 0) lines.push(line("Cache write", cacheWrite, tier.cacheWriteMicroUsdPerMTok));
  lines.push(line("Output", usage.outputTokens, tier.outputMicroUsdPerMTok));

  // Integer units only; the single division to cents happens here.
  const units = lines.reduce((sum, entry) => sum + entry.units, 0);
  const tokenCents = units / UNITS_PER_CENT;
  const webSearch = webSearchCost(receipt, ANTHROPIC_WEB_SEARCH_USD);

  return {
    kind: "known",
    cents: webSearch === undefined ? tokenCents : roundedCents(tokenCents + webSearch.cents),
    approximate: cacheWrite > 0,
    lines,
    priceFileDate: ANTHROPIC_PRICES.date,
    ...(webSearch === undefined ? {} : { webSearch }),
  };
}

/** A single call as a receipt, so costFor can price it the same way as a full receipt. */
export function receiptCallAsReceipt(receipt: Receipt, call: ReceiptCall): Receipt {
  return {
    id: receipt.id,
    provider: receipt.provider,
    model: receipt.model,
    ...(receipt.ranOn === undefined ? {} : { ranOn: receipt.ranOn }),
    startedAt: call.startedAt,
    finishedAt: call.finishedAt,
    request: call.request,
    response: call.response,
    ...(call.usage === undefined ? {} : { usage: call.usage }),
    ...(call.cost === undefined ? {} : { cost: call.cost }),
    ...(call.servedBy === undefined ? {} : { servedBy: call.servedBy }),
  };
}

export interface ReceiptCostSummary {
  knownCents: number;
  unknown: boolean;
  allFree: boolean;
  webSearchCount: number;
  webSearchCents: number;
}

function summaryOfCost(cost: CostResult): ReceiptCostSummary {
  if (cost.kind === "free") {
    return { knownCents: 0, unknown: false, allFree: true, webSearchCount: 0, webSearchCents: 0 };
  }
  if (cost.kind === "known") {
    return {
      knownCents: cost.cents,
      unknown: false,
      allFree: false,
      webSearchCount: cost.webSearch?.count ?? 0,
      webSearchCents: cost.webSearch?.cents ?? 0,
    };
  }
  return { knownCents: 0, unknown: true, allFree: false, webSearchCount: 0, webSearchCents: 0 };
}

/** Cost of a receipt, adding up the calls that finished when it has a calls list. */
export function receiptCostSummary(receipt: Receipt): ReceiptCostSummary {
  if (receipt.calls !== undefined && receipt.calls.length > 0) {
    let knownCents = 0;
    let unknown = false;
    let allFree = true;
    let webSearchCount = 0;
    let webSearchCents = 0;
    for (const call of receipt.calls) {
      const part = summaryOfCost(costFor(receiptCallAsReceipt(receipt, call)));
      knownCents += part.knownCents;
      webSearchCount += part.webSearchCount;
      webSearchCents += part.webSearchCents;
      if (part.unknown) unknown = true;
      if (!part.allFree) allFree = false;
    }
    return { knownCents, unknown, allFree, webSearchCount, webSearchCents };
  }
  return summaryOfCost(costFor(receipt));
}

/** Two significant digits below one cent, two decimals from one cent up. */
export function formatCents(cents: number): string {
  if (cents === 0) return "0¢";
  if (cents >= 1) {
    const whole = new Intl.NumberFormat("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(cents);
    return `${whole}¢`;
  }
  const magnitude = Math.floor(Math.log10(cents));
  const fractionDigits = Math.min(20, Math.max(0, 1 - magnitude));
  const small = new Intl.NumberFormat("en-US", {
    maximumFractionDigits: fractionDigits,
  }).format(cents);
  return `${small}¢`;
}

/**
 * Claude's vision formula: ceil(width / 28) × ceil(height / 28) patches per image,
 * capped at the model tier's visual-token budget. Unlisted models use the high tier.
 */
export function claudeImageTokens(width: number, height: number, model?: string): number {
  const tokens = claudeVisualTokens(width, height);
  const tier = CLAUDE_VISION_TIERS[model === undefined ? "high" : claudeVisionTier(model)];
  return Math.min(tokens, tier.maxTokens);
}

export function claudeImageInputTokens(
  images: ReadonlyArray<Pick<ImageRef, "width" | "height">>,
  model?: string,
): number {
  return images.reduce(
    (sum, image) => sum + claudeImageTokens(image.width, image.height, model),
    0,
  );
}

/** Image input tokens for a provider; null means the estimate is unknown. */
export function estimateImageInputTokens(
  provider: ProviderId,
  images: ReadonlyArray<Pick<ImageRef, "width" | "height">>,
  model?: string,
): number | null {
  if (images.length === 0) return 0;
  if (provider === "anthropic") return claudeImageInputTokens(images, model);
  if (provider === "demo") return 0;
  return null;
}

/** Pre-send image token estimate over attached images and rendered tool pages. */
export function estimateConversationImageTokens(
  provider: ProviderId,
  messages: readonly Message[],
  model?: string,
): number | null {
  const sizes: Array<{ width: number; height: number }> = [];
  for (const message of messages) {
    for (const image of message.images ?? []) {
      sizes.push({ width: image.width, height: image.height });
    }
    for (const round of message.rounds ?? []) {
      for (const call of round.calls) {
        for (const image of call.result.images ?? []) {
          const size = imageSize(base64ToBytes(image.base64));
          sizes.push(size ?? { width: 0, height: 0 });
        }
      }
    }
  }
  return estimateImageInputTokens(provider, sizes, model);
}

/** An Ollama estimate of a hundredth of a cent or more reads to two decimals. */
/** A receipt's cost for compact labels: free as $0, known as cents, otherwise "?". */
export function formatReceiptCost(receipt: Receipt | undefined): string {
  if (receipt === undefined) return "?";
  const cost = costFor(receipt);
  if (cost.kind === "free") return formatCents(0);
  if (cost.kind === "known") return formatCents(cost.cents);
  return "?";
}

export function formatEstimateCents(cents: number): string {
  if (cents >= 0.01 && cents < 1) return `${cents.toFixed(2)}¢`;
  return formatCents(cents);
}

/** Text token estimate used before sending: characters ÷ 4, rounded up. */
export function estimateTextTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/** File input tokens for a provider; an Anthropic PDF adds visual tokens per page. */
export function estimateFileTokens(
  file: Pick<FileRef, "kind" | "pages"> & { text?: string },
  provider: ProviderId,
): number {
  const textTokens = estimateTextTokens(file.text ?? "");
  if (
    provider === "anthropic" &&
    file.kind === "pdf" &&
    (file.pages ?? 0) <= ANTHROPIC_PDF_MAX_PAGES
  ) {
    return textTokens + ANTHROPIC_PDF_PAGE_IMAGE_TOKENS * (file.pages ?? 0);
  }
  return textTokens;
}

/** All attached-file tokens across a conversation for one provider. */
function estimateConversationFileTokens(
  provider: ProviderId,
  messages: readonly Message[],
): number {
  let total = 0;
  for (const message of messages) {
    for (const file of message.files ?? []) {
      total += estimateFileTokens(file as FileRef & { text?: string }, provider);
    }
  }
  return total;
}

/** Pre-send attachment estimate: images and rendered pages plus attached files. */
export function estimateConversationAttachmentTokens(
  provider: ProviderId,
  messages: readonly Message[],
  model?: string,
): number | null {
  const images = estimateConversationImageTokens(provider, messages, model);
  if (images === null) return null;
  return images + estimateConversationFileTokens(provider, messages);
}

/** "$9.4k"-style compact estimate used on attachment tiles and the summary line. */
export function formatTokenEstimate(tokens: number): string {
  const rounded = Math.max(0, Math.round(tokens));
  if (rounded < 1000) return `~${rounded}`;
  const thousands = (rounded / 1000).toFixed(1).replace(/\.0$/, "");
  return `~${thousands}k`;
}

type InputPrice =
  | { kind: "free" }
  | { kind: "known"; usdPerMTok: number }
  | { kind: "unknown" };

/** Pre-send input price for a model from the dated price files. */
export function preSendInputPrice(
  provider: ProviderId,
  model: string,
  openRouterInUsdPerM?: number | null,
): InputPrice {
  if (provider === "demo") return { kind: "free" };
  if (provider === "anthropic") {
    const price = ANTHROPIC_PRICES.models[model];
    return price === undefined
      ? { kind: "unknown" }
      : { kind: "known", usdPerMTok: price.upTo100k.inputMicroUsdPerMTok / 1_000_000 };
  }
  if (provider === "deepseek") {
    const price = DEEPSEEK_PRICES.models[model];
    // Use the peak miss rate: a pre-send estimate should not understate the next call.
    return price === undefined
      ? { kind: "unknown" }
      : { kind: "known", usdPerMTok: price.peak.cacheMissMicroUsdPerMTok / 1_000_000 };
  }
  if (provider === "openai") {
    const price = OPENAI_PRICES.models[model];
    return price === undefined
      ? { kind: "unknown" }
      : { kind: "known", usdPerMTok: price.inputMicroUsdPerMTok / 1_000_000 };
  }
  if (provider === "ollama" || provider === "ollama-cloud") {
    const cloud = provider === "ollama-cloud" || isCloudModelName(model);
    if (!cloud) return { kind: "free" };
    const key = ollamaPriceKey(model);
    const price = key === null ? undefined : OLLAMA_CLOUD_PRICES.models[key];
    if (price === undefined) return { kind: "unknown" };
    const usd = price.standard.inputMicroUsdPerMTok / 1_000_000;
    return usd === 0 ? { kind: "free" } : { kind: "known", usdPerMTok: usd };
  }
  if (openRouterInUsdPerM === undefined || openRouterInUsdPerM === null) {
    return { kind: "unknown" };
  }
  return openRouterInUsdPerM === 0
    ? { kind: "free" }
    : { kind: "known", usdPerMTok: openRouterInUsdPerM };
}

export function estimateInputCostCents(tokens: number, price: InputPrice): number | null {
  if (price.kind === "free") return 0;
  if (price.kind === "unknown") return null;
  return (tokens * price.usdPerMTok * 100) / 1_000_000;
}
