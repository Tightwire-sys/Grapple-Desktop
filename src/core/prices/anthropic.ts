/** One model's rates, in integer micro-USD per million tokens. */
export interface PriceTier {
  inputMicroUsdPerMTok: number;
  outputMicroUsdPerMTok: number;
  cacheWriteMicroUsdPerMTok: number;
  cacheReadMicroUsdPerMTok: number;
}

export interface ModelPrice {
  /** The rate for a prompt of 100,000 tokens or fewer. */
  upTo100k: PriceTier;
  /** Present only when the price changes above 100,000 prompt tokens. */
  over100k?: PriceTier;
}

/**
 * From https://platform.claude.com/docs/en/about-claude/pricing, checked 2026-12-23.
 * USD per million tokens, as integers in micro-USD: 0.125 becomes 125000.
 */
export const ANTHROPIC_PRICES: {
  date: string;
  source: string;
  models: Record<string, ModelPrice>;
} = {
  date: "2026-12-23",
  source: "https://platform.claude.com/docs/en/about-claude/pricing",
  models: {
    "claude-opus-5-6": {
      upTo100k: {
        inputMicroUsdPerMTok: 4_000_000,
        outputMicroUsdPerMTok: 20_000_000,
        cacheWriteMicroUsdPerMTok: 5_000_000,
        cacheReadMicroUsdPerMTok: 200_000,
      },
    },
    "claude-sonnet-5-6": {
      upTo100k: {
        inputMicroUsdPerMTok: 2_000_000,
        outputMicroUsdPerMTok: 10_000_000,
        cacheWriteMicroUsdPerMTok: 2_500_000,
        cacheReadMicroUsdPerMTok: 100_000,
      },
    },
    "claude-opus-5-5": {
      upTo100k: {
        inputMicroUsdPerMTok: 4_000_000,
        outputMicroUsdPerMTok: 20_000_000,
        cacheWriteMicroUsdPerMTok: 5_000_000,
        cacheReadMicroUsdPerMTok: 200_000,
      },
    },
    "claude-sonnet-5-5": {
      upTo100k: {
        inputMicroUsdPerMTok: 2_000_000,
        outputMicroUsdPerMTok: 10_000_000,
        cacheWriteMicroUsdPerMTok: 2_500_000,
        cacheReadMicroUsdPerMTok: 100_000,
      },
    },
    "claude-haiku-5-5": {
      upTo100k: {
        inputMicroUsdPerMTok: 100_000,
        outputMicroUsdPerMTok: 500_000,
        cacheWriteMicroUsdPerMTok: 125_000,
        cacheReadMicroUsdPerMTok: 10_000,
      },
      over100k: {
        inputMicroUsdPerMTok: 500_000,
        outputMicroUsdPerMTok: 2_500_000,
        cacheWriteMicroUsdPerMTok: 625_000,
        cacheReadMicroUsdPerMTok: 50_000,
      },
    },
  },
};
