export interface OpenRouterPriceOverride {
  minPromptTokens: number;
  inUsdPerM: number;
  outUsdPerM: number;
  cacheReadUsdPerM?: number | null;
  cacheWriteUsdPerM?: number | null;
}

export interface OpenRouterModel {
  id: string;
  name: string;
  inUsdPerM: number;
  outUsdPerM: number;
  /** pricing.input_cache_read in USD per million tokens, or null when missing. */
  cacheReadUsdPerM?: number | null;
  /** pricing.input_cache_write in USD per million tokens, or null when missing. */
  cacheWriteUsdPerM?: number | null;
  /** pricing.overrides by min_prompt_tokens, ascending, when present. */
  priceOverrides?: OpenRouterPriceOverride[];
  /** architecture.input_modalities, or null when the list didn't say. */
  inputModalities?: string[] | null;
  /** supported_parameters from OpenRouter's models list, or null when absent. */
  supportedParameters?: string[] | null;
  /** top_provider.max_completion_tokens from OpenRouter's models list, or null when absent. */
  maxCompletionTokens?: number | null;
  /** The smaller of context_length and top_provider.context_length, or null when neither is listed. */
  contextLength?: number | null;
  /** reasoning.supported_efforts, default_effort and mandatory, when present. */
  reasoning?: {
    /** Explicit null means every level; undefined means the list was missing. */
    supportedEfforts: string[] | null | undefined;
    defaultEffort: string | null;
    mandatory?: boolean | null;
  } | null;
}

export interface OpenRouterModelPrice {
  inUsdPerM: number;
  outUsdPerM: number;
  cacheReadUsdPerM: number | null;
  cacheWriteUsdPerM: number | null;
}

interface RawPricing {
  prompt?: unknown;
  completion?: unknown;
  input_cache_read?: unknown;
  input_cache_write?: unknown;
  overrides?: unknown;
}

interface RawModel {
  id?: unknown;
  name?: unknown;
  pricing?: RawPricing;
  architecture?: { input_modalities?: unknown };
  supported_parameters?: unknown;
  context_length?: unknown;
  top_provider?: { max_completion_tokens?: unknown; context_length?: unknown };
  reasoning?: unknown;
}

function usdPerM(value: unknown): number | null {
  if (typeof value !== "string" || value === "-1") return null;
  const usd = Number(value);
  return Number.isFinite(usd) ? usd * 1_000_000 : null;
}

function parseOverrides(
  raw: unknown,
  base: OpenRouterModelPrice,
): OpenRouterPriceOverride[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: OpenRouterPriceOverride[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const record = item as RawPricing & { min_prompt_tokens?: unknown };
    const min = record.min_prompt_tokens;
    if (typeof min !== "number" || !Number.isFinite(min) || min < 0) continue;
    const inUsd = usdPerM(record.prompt) ?? base.inUsdPerM;
    const outUsd = usdPerM(record.completion) ?? base.outUsdPerM;
    const cacheRead =
      record.input_cache_read === undefined ? undefined : usdPerM(record.input_cache_read);
    const cacheWrite =
      record.input_cache_write === undefined ? undefined : usdPerM(record.input_cache_write);
    out.push({
      minPromptTokens: min,
      inUsdPerM: inUsd,
      outUsdPerM: outUsd,
      ...(cacheRead === undefined ? {} : { cacheReadUsdPerM: cacheRead }),
      ...(cacheWrite === undefined ? {} : { cacheWriteUsdPerM: cacheWrite }),
    });
  }
  if (out.length === 0) return undefined;
  out.sort((left, right) => left.minPromptTokens - right.minPromptTokens);
  return out;
}

/** The effective prices for a prompt size, applying OpenRouter's min_prompt_tokens overrides. */
export function modelPriceAt(
  model: OpenRouterModel,
  promptTokens: number,
): OpenRouterModelPrice {
  let price: OpenRouterModelPrice = {
    inUsdPerM: model.inUsdPerM,
    outUsdPerM: model.outUsdPerM,
    cacheReadUsdPerM: model.cacheReadUsdPerM ?? null,
    cacheWriteUsdPerM: model.cacheWriteUsdPerM ?? null,
  };
  for (const override of model.priceOverrides ?? []) {
    if (override.minPromptTokens > promptTokens) break;
    price = {
      inUsdPerM: override.inUsdPerM,
      outUsdPerM: override.outUsdPerM,
      cacheReadUsdPerM:
        override.cacheReadUsdPerM === undefined
          ? price.cacheReadUsdPerM
          : override.cacheReadUsdPerM,
      cacheWriteUsdPerM:
        override.cacheWriteUsdPerM === undefined
          ? price.cacheWriteUsdPerM
          : override.cacheWriteUsdPerM,
    };
  }
  return price;
}

interface RawList {
  data?: unknown;
}

/** OpenRouter's models list, trimmed to what the picker shows. Dynamic "-1" prices are dropped. */
export function parseModels(json: string): OpenRouterModel[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return [];
  }
  const data = (parsed as RawList | null)?.data;
  if (!Array.isArray(data)) return [];

  const models: OpenRouterModel[] = [];
  for (const raw of data as RawModel[]) {
    const id = typeof raw?.id === "string" ? raw.id : null;
    if (id === null) continue;
    const prompt = raw.pricing?.prompt;
    const completion = raw.pricing?.completion;
    if (prompt === "-1" || completion === "-1") continue;
    const inUsd = typeof prompt === "string" ? Number(prompt) : NaN;
    const outUsd = typeof completion === "string" ? Number(completion) : NaN;
    if (!Number.isFinite(inUsd) || !Number.isFinite(outUsd)) continue;
    const basePrice: OpenRouterModelPrice = {
      inUsdPerM: inUsd * 1_000_000,
      outUsdPerM: outUsd * 1_000_000,
      cacheReadUsdPerM: usdPerM(raw.pricing?.input_cache_read),
      cacheWriteUsdPerM: usdPerM(raw.pricing?.input_cache_write),
    };
    const priceOverrides = parseOverrides(raw.pricing?.overrides, basePrice);

    const rawName = typeof raw.name === "string" ? raw.name : id;
    const rawModalities = raw.architecture?.input_modalities;
    const inputModalities = Array.isArray(rawModalities)
      ? rawModalities.filter((item): item is string => typeof item === "string")
      : null;
    const rawSupported = raw.supported_parameters;
    const supportedParameters = Array.isArray(rawSupported)
      ? rawSupported.filter((item): item is string => typeof item === "string")
      : null;
    const rawMax = raw.top_provider?.max_completion_tokens;
    const maxCompletionTokens =
      typeof rawMax === "number" && Number.isFinite(rawMax) && rawMax > 0
        ? Math.floor(rawMax)
        : null;
    const contextValues = [raw.context_length, raw.top_provider?.context_length]
      .filter(
        (value): value is number =>
          typeof value === "number" && Number.isFinite(value) && value > 0,
      )
      .map((value) => Math.floor(value));
    const contextLength =
      contextValues.length === 0 ? null : Math.min(...contextValues);
    let reasoning: OpenRouterModel["reasoning"];
    if (typeof raw.reasoning === "object" && raw.reasoning !== null) {
      const info = raw.reasoning as {
        supported_efforts?: unknown;
        default_effort?: unknown;
        mandatory?: unknown;
      };
      const supportedEfforts =
        info.supported_efforts === null
          ? null
          : Array.isArray(info.supported_efforts)
            ? info.supported_efforts.filter((item): item is string => typeof item === "string")
            : undefined;
      const defaultEffort =
        typeof info.default_effort === "string" ? info.default_effort : null;
      const mandatory = typeof info.mandatory === "boolean" ? info.mandatory : null;
      reasoning = {
        supportedEfforts,
        defaultEffort,
        ...(mandatory === null ? {} : { mandatory }),
      };
    }
    models.push({
      id,
      name: rawName.replace(/^[^:]+:\s+/, ""),
      inUsdPerM: inUsd * 1_000_000,
      outUsdPerM: outUsd * 1_000_000,
      cacheReadUsdPerM: basePrice.cacheReadUsdPerM,
      cacheWriteUsdPerM: basePrice.cacheWriteUsdPerM,
      ...(priceOverrides === undefined ? {} : { priceOverrides }),
      inputModalities,
      supportedParameters,
      maxCompletionTokens,
      contextLength,
      ...(reasoning === undefined ? {} : { reasoning }),
    });
  }
  return models;
}

/** Every word must appear in the name or the id, case-insensitively. */
export function searchModels<T extends { id: string; name: string }>(
  models: T[],
  query: string,
): T[] {
  const words = query.toLowerCase().split(/\s+/).filter((word) => word.length > 0);
  if (words.length === 0) return models;
  return models.filter((model) => {
    const haystack = `${model.name} ${model.id}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}

function price(value: number): string {
  if (Number.isInteger(value)) return String(value);
  if (value >= 0.01) return value.toFixed(2);
  return String(Number(value.toFixed(4)));
}

/** "$2 / $10", "$0.27 / $1.10" or "Free". */
export function formatPrice(inUsdPerM: number, outUsdPerM: number): string {
  if (inUsdPerM === 0 && outUsdPerM === 0) return "Free";
  return `$${price(inUsdPerM)} / $${price(outUsdPerM)}`;
}

const MAKER_FOR_PREFIX: Record<string, string> = {
  anthropic: "anthropic",
  openai: "openai",
  google: "google",
  deepseek: "deepseek",
  qwen: "qwen",
  "z-ai": "zai",
  tencent: "tencent_hunyuan",
  minimax: "minimax",
  moonshotai: "moonshot",
  nvidia: "nvidia",
  "meta-llama": "meta_ai",
  meta: "meta_ai",
  xiaomi: "xiaomi_mimo",
  mistralai: "mistral",
  "stepfun-ai": "stepfun",
  stepfun: "stepfun",
  baidu: "baidu_ernie",
  cohere: "cohere",
  upstage: "upstage",
  "bytedance-seed": "bytedance_seed",
  bytedance: "bytedance_seed",
  "x-ai": "xai",
  perplexity: "perplexity",
};

/** The maker icon for an OpenRouter id's prefix; an unknown maker gets the chip. */
export function makerIcon(modelId: string): string {
  const prefix = modelId.split("/")[0] ?? "";
  return MAKER_FOR_PREFIX[prefix] ?? "model-16";
}
