import { OLLAMA_PRICING_URL } from "../config";

/** One model's rates, in integer micro-USD per million tokens. */
interface OllamaRates {
  inputMicroUsdPerMTok: number;
  cachedInputMicroUsdPerMTok: number;
  outputMicroUsdPerMTok: number;
}

interface OllamaModelPrice {
  standard: OllamaRates;
  /** Present only when the model has an off-peak row. */
  offPeak?: OllamaRates;
}

/** From the Ollama price page (see OLLAMA_PRICING_URL), checked 2026-12-02. Micro-USD. */
export const OLLAMA_CLOUD_PRICES: {
  date: string;
  source: string;
  peak: { startUtcHour: number; endUtcHour: number };
  models: Record<string, OllamaModelPrice>;
} = {
  date: "2026-12-02",
  source: OLLAMA_PRICING_URL,
  peak: { startUtcHour: 12, endUtcHour: 18 },
  models: {
    beam: {
      standard: {
        inputMicroUsdPerMTok: 125_000,
        cachedInputMicroUsdPerMTok: 15_000,
        outputMicroUsdPerMTok: 400_000,
      },
    },
    "deepseek-v4.1-flash": {
      standard: {
        inputMicroUsdPerMTok: 300_000,
        cachedInputMicroUsdPerMTok: 6_000,
        outputMicroUsdPerMTok: 1_200_000,
      },
      offPeak: {
        inputMicroUsdPerMTok: 150_000,
        cachedInputMicroUsdPerMTok: 3_000,
        outputMicroUsdPerMTok: 600_000,
      },
    },
    "deepseek-v4-pro": {
      standard: {
        inputMicroUsdPerMTok: 1_320_000,
        cachedInputMicroUsdPerMTok: 44_000,
        outputMicroUsdPerMTok: 3_960_000,
      },
      offPeak: {
        inputMicroUsdPerMTok: 660_000,
        cachedInputMicroUsdPerMTok: 22_000,
        outputMicroUsdPerMTok: 1_980_000,
      },
    },
    gemma4: {
      standard: {
        inputMicroUsdPerMTok: 140_000,
        cachedInputMicroUsdPerMTok: 50_000,
        outputMicroUsdPerMTok: 400_000,
      },
    },
    "glm-5.3": {
      standard: {
        inputMicroUsdPerMTok: 1_400_000,
        cachedInputMicroUsdPerMTok: 260_000,
        outputMicroUsdPerMTok: 4_400_000,
      },
    },
    "glm-5.3-flash": {
      standard: {
        inputMicroUsdPerMTok: 150_000,
        cachedInputMicroUsdPerMTok: 30_000,
        outputMicroUsdPerMTok: 500_000,
      },
    },
    "glm-5.2": {
      standard: {
        inputMicroUsdPerMTok: 1_400_000,
        cachedInputMicroUsdPerMTok: 260_000,
        outputMicroUsdPerMTok: 4_400_000,
      },
    },
    "gpt-oss:120b": {
      standard: {
        inputMicroUsdPerMTok: 150_000,
        cachedInputMicroUsdPerMTok: 14_000,
        outputMicroUsdPerMTok: 600_000,
      },
    },
    "gpt-oss:20b": {
      standard: {
        inputMicroUsdPerMTok: 70_000,
        cachedInputMicroUsdPerMTok: 35_000,
        outputMicroUsdPerMTok: 300_000,
      },
    },
    hy4: {
      standard: {
        inputMicroUsdPerMTok: 834_000,
        cachedInputMicroUsdPerMTok: 42_000,
        outputMicroUsdPerMTok: 2_501_000,
      },
    },
    "inkling-2-small": {
      standard: {
        inputMicroUsdPerMTok: 300_000,
        cachedInputMicroUsdPerMTok: 30_000,
        outputMicroUsdPerMTok: 1_000_000,
      },
    },
    "kimi-k3.1-pro": {
      standard: {
        inputMicroUsdPerMTok: 2_000_000,
        cachedInputMicroUsdPerMTok: 200_000,
        outputMicroUsdPerMTok: 10_000_000,
      },
    },
    "kimi-k3": {
      standard: {
        inputMicroUsdPerMTok: 3_000_000,
        cachedInputMicroUsdPerMTok: 300_000,
        outputMicroUsdPerMTok: 15_000_000,
      },
    },
    "kimi-k2.7-code": {
      standard: {
        inputMicroUsdPerMTok: 950_000,
        cachedInputMicroUsdPerMTok: 190_000,
        outputMicroUsdPerMTok: 4_000_000,
      },
    },
    "kimi-k2.6": {
      standard: {
        inputMicroUsdPerMTok: 950_000,
        cachedInputMicroUsdPerMTok: 160_000,
        outputMicroUsdPerMTok: 4_000_000,
      },
    },
    "mimo-v2.6-flash": {
      standard: {
        inputMicroUsdPerMTok: 140_000,
        cachedInputMicroUsdPerMTok: 2_800,
        outputMicroUsdPerMTok: 280_000,
      },
    },
    "mimo-v2.6-pro": {
      standard: {
        inputMicroUsdPerMTok: 435_000,
        cachedInputMicroUsdPerMTok: 3_600,
        outputMicroUsdPerMTok: 870_000,
      },
    },
    "minimax-m3.1-flash": {
      standard: {
        inputMicroUsdPerMTok: 150_000,
        cachedInputMicroUsdPerMTok: 15_000,
        outputMicroUsdPerMTok: 600_000,
      },
    },
    "minimax-m3": {
      standard: {
        inputMicroUsdPerMTok: 600_000,
        cachedInputMicroUsdPerMTok: 120_000,
        outputMicroUsdPerMTok: 2_400_000,
      },
    },
    "mistral-large-4": {
      standard: {
        inputMicroUsdPerMTok: 700_000,
        cachedInputMicroUsdPerMTok: 70_000,
        outputMicroUsdPerMTok: 2_100_000,
      },
    },
    "muse-spark-open": {
      standard: {
        inputMicroUsdPerMTok: 1_250_000,
        cachedInputMicroUsdPerMTok: 150_000,
        outputMicroUsdPerMTok: 4_250_000,
      },
    },
    "nemotron-3-super": {
      standard: {
        inputMicroUsdPerMTok: 15_000,
        cachedInputMicroUsdPerMTok: 15_000,
        outputMicroUsdPerMTok: 600_000,
      },
    },
    "nemotron-3-ultra": {
      standard: {
        inputMicroUsdPerMTok: 100_000,
        cachedInputMicroUsdPerMTok: 100_000,
        outputMicroUsdPerMTok: 3_000_000,
      },
    },
  },
};

/** The row a model's name finds, or null. */
export function ollamaPriceKey(name: string): string | null {
  const models = OLLAMA_CLOUD_PRICES.models;
  if (Object.prototype.hasOwnProperty.call(models, name)) return name;
  for (const suffix of ["-cloud", ":cloud"]) {
    if (name.endsWith(suffix)) {
      const trimmed = name.slice(0, -suffix.length);
      if (Object.prototype.hasOwnProperty.call(models, trimmed)) return trimmed;
    }
  }
  const beforeColon = name.split(":")[0] ?? "";
  if (beforeColon !== name && Object.prototype.hasOwnProperty.call(models, beforeColon)) {
    return beforeColon;
  }
  return null;
}

/**
 * Off-peak is outside 12:00–18:00 UTC on a weekday, and all weekend.
 * An unreadable timestamp counts as peak, so an estimate is never understated.
 */
export function isOffPeak(iso: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(iso);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  // 1970-01-01 was a Thursday (4). This avoids a clock read inside core.
  const days = Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
  const weekday = (days + 4) % 7;
  if (weekday === 0 || weekday === 6) return true;
  return hour < OLLAMA_CLOUD_PRICES.peak.startUtcHour || hour >= OLLAMA_CLOUD_PRICES.peak.endUtcHour;
}

/** True only when this call gets an off-peak rate the model actually lists. */
export function offPeakApplied(name: string, startedAt: string): boolean {
  const key = ollamaPriceKey(name);
  if (key === null) return false;
  return OLLAMA_CLOUD_PRICES.models[key]?.offPeak !== undefined && isOffPeak(startedAt);
}
