import { OPENAI_PRICING_URL } from "../config";

/** One rate row, in integer micro-USD per million tokens. */
export interface OpenAIModelPrice {
  inputMicroUsdPerMTok: number;
  cacheReadMicroUsdPerMTok: number;
  cacheWriteMicroUsdPerMTok: number;
  outputMicroUsdPerMTok: number;
}

/** Prompts longer than this pay the long prompt rates for the whole call. */
export const OPENAI_LONG_PROMPT_TOKENS = 272_000;

/** From OpenAI's pricing page (see OPENAI_PRICING_URL), checked 2026-12-23. Micro-USD. */
export const OPENAI_PRICES: {
  date: string;
  source: string;
  models: Record<string, OpenAIModelPrice>;
} = {
  date: "2026-12-23",
  source: OPENAI_PRICING_URL,
  models: {
    "gpt-6.3-astra": {
      inputMicroUsdPerMTok: 8_000_000,
      cacheReadMicroUsdPerMTok: 400_000,
      cacheWriteMicroUsdPerMTok: 10_000_000,
      outputMicroUsdPerMTok: 40_000_000,
    },
    "gpt-6.2-sol": {
      inputMicroUsdPerMTok: 2_000_000,
      cacheReadMicroUsdPerMTok: 100_000,
      cacheWriteMicroUsdPerMTok: 2_500_000,
      outputMicroUsdPerMTok: 10_000_000,
    },
    "gpt-6.1-terra": {
      inputMicroUsdPerMTok: 1_000_000,
      cacheReadMicroUsdPerMTok: 50_000,
      cacheWriteMicroUsdPerMTok: 1_250_000,
      outputMicroUsdPerMTok: 5_000_000,
    },
    "gpt-6-luna": {
      inputMicroUsdPerMTok: 100_000,
      cacheReadMicroUsdPerMTok: 10_000,
      cacheWriteMicroUsdPerMTok: 125_000,
      outputMicroUsdPerMTok: 500_000,
    },
  },
};
