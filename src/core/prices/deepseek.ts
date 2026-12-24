import { DEEPSEEK_PRICING_URL } from "../config";

/** One rate row, in integer micro-USD per million tokens. */
interface DeepSeekRates {
  cacheHitMicroUsdPerMTok: number;
  cacheMissMicroUsdPerMTok: number;
  outputMicroUsdPerMTok: number;
}

interface DeepSeekModelPrice {
  peak: DeepSeekRates;
  offPeak: DeepSeekRates;
}

/** From the DeepSeek pricing page (see DEEPSEEK_PRICING_URL), checked 2026-12-16. Micro-USD. */
export const DEEPSEEK_PRICES: {
  date: string;
  source: string;
  models: Record<string, DeepSeekModelPrice>;
} = {
  date: "2026-12-16",
  source: DEEPSEEK_PRICING_URL,
  models: {
    "deepseek-flash": {
      peak: {
        cacheHitMicroUsdPerMTok: 6_000,
        cacheMissMicroUsdPerMTok: 300_000,
        outputMicroUsdPerMTok: 1_200_000,
      },
      offPeak: {
        cacheHitMicroUsdPerMTok: 3_000,
        cacheMissMicroUsdPerMTok: 150_000,
        outputMicroUsdPerMTok: 600_000,
      },
    },
    "deepseek-v4-pro": {
      peak: {
        cacheHitMicroUsdPerMTok: 44_000,
        cacheMissMicroUsdPerMTok: 1_320_000,
        outputMicroUsdPerMTok: 3_960_000,
      },
      offPeak: {
        cacheHitMicroUsdPerMTok: 22_000,
        cacheMissMicroUsdPerMTok: 660_000,
        outputMicroUsdPerMTok: 1_980_000,
      },
    },
  },
};

/**
 * Peak is 01:00–04:00 and 06:00–10:00 UTC, Monday to Friday.
 * An unreadable timestamp counts as peak, so a cost is never understated.
 */
export function isDeepSeekPeak(iso: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(iso);
  if (!match) return true;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  // 1970-01-01 was a Thursday (4). This avoids a clock read inside core.
  const days = Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
  const weekday = (days + 4) % 7;
  if (weekday === 0 || weekday === 6) return false;
  const minutes = hour * 60 + minute;
  const morning = minutes >= 60 && minutes < 240;
  const late = minutes >= 360 && minutes < 600;
  return morning || late;
}
