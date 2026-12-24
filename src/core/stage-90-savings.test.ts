import { describe, expect, it } from "vitest";
import { computeReceiptSaved, askedForCache } from "./savings";
import { costFor } from "./cost";
import type { Receipt, ToolRound } from "./types";

const NOW = "2026-12-07T02:00:00.000Z";

function receipt(overrides: Partial<Receipt> = {}): Receipt {
  const body = JSON.stringify({
    model: "claude-sonnet-5-5",
    max_tokens: 1000,
    stream: true,
    messages: [{ role: "user", content: "Hi" }],
    cache_control: { type: "ephemeral" },
  });
  return {
    id: "r1",
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    startedAt: NOW,
    finishedAt: NOW,
    request: { url: "https://api.anthropic.com/v1/messages", headers: {}, body },
    response: { status: 200, stopReason: "end_turn" },
    usage: { inputTokens: 10_000, cacheReadTokens: 0, outputTokens: 100 },
    ...overrides,
  };
}

function cleanedRound(originalTokens: number, sentTokens: number): ToolRound[] {
  return [
    {
      text: "",
      calls: [
        {
          id: "t1",
          name: "mcp__srv__read",
          input: {},
          result: { content: "sent", isError: false },
          state: "done",
          cleaned: {
            original: "original",
            originalTokens,
            sentTokens,
          },
        },
      ],
    },
  ];
}

describe("stage 90: savings on the receipt", () => {
  it("adds prompt caching and cleaned tool results, with the summary in tokens only", () => {
    const receiptValue = receipt({
      usage: {
        inputTokens: 10_000,
        cacheReadTokens: 100_000,
        cacheWriteTokens: 0,
        outputTokens: 100,
      },
    });
    const saved = computeReceiptSaved({
      receipt: receiptValue,
      rounds: cleanedRound(5_000, 1_000),
      summary: { beforeTokens: 1_000, afterTokens: 100 },
    });
    // Caching: 100,000 × ($2.00 − $0.10)/M = $0.19 = 19¢.
    expect(saved?.cache).toEqual({ tokens: 100_000, reused: true, cents: 19 });
    // Cleaning: 4,000 × $2.50/M at the cache-write price = $0.01 = 1¢.
    expect(saved?.cleaned).toEqual({
      originalTokens: 5_000,
      sentTokens: 1_000,
      tokensSaved: 4_000,
      cents: 1,
    });
    expect(saved?.summary?.tokensSaved).toBe(900);
    // 19 + 1 = 20¢; the summary adds no amount.
    expect(saved?.totalCents).toBeCloseTo(20, 10);
    expect(saved?.setUpToSave).toBeUndefined();
  });

  it("shows a caching cost on a first message and Set up to save when nothing else has an amount", () => {
    const saved = computeReceiptSaved({
      receipt: receipt({
        usage: {
          inputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 50_000,
          outputTokens: 100,
        },
      }),
    });
    // 50,000 × ($2.50 − $2.00)/M = $0.025 = 2.5¢ now.
    expect(saved?.cache).toEqual({ tokens: 50_000, reused: false, cents: 2.5 });
    expect(saved?.setUpToSave).toBe(true);
    expect(saved?.totalCents).toBeUndefined();
  });

  it("takes caching's cost off cleaning, with no amount until the result is above zero", () => {
    const receiptValue = receipt({
      usage: {
        inputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 100_000,
        outputTokens: 100,
      },
    });
    // Caching cost: 100,000 × $0.50/M = $0.05 = 5¢.
    const small = computeReceiptSaved({
      receipt: receiptValue,
      rounds: cleanedRound(100, 90),
    });
    // 10 × $2.50/M = 0.0025¢, below the 5¢ cost.
    expect(small?.cache?.cents).toBeCloseTo(5, 10);
    expect(small?.cleaned?.cents).toBeCloseTo(0.0025, 10);
    expect(small?.setUpToSave).toBeUndefined();
    expect(small?.totalCents).toBeUndefined();

    const large = computeReceiptSaved({
      receipt: receiptValue,
      rounds: cleanedRound(1_000, 900),
    }); // 100 tokens × $2.50/M = 0.025¢, still below 5¢
    expect(large?.totalCents).toBeUndefined();

    const bigger = computeReceiptSaved({
      receipt: receiptValue,
      rounds: cleanedRound(30_000, 0),
    }); // 30,000 × $2.50/M = 7.5¢; minus 5¢ = 2.5¢
    expect(bigger?.totalCents).toBeCloseTo(2.5, 10);
    expect(bigger?.totalCents).toBeGreaterThan(0);
  });

  it("shows a summary row with tokens only and no box when there is nothing to show", () => {
    const saved = computeReceiptSaved({
      receipt: receipt({ request: { url: "", headers: {}, body: "{}" } }),
      summary: { beforeTokens: 160_000, afterTokens: 7_750 },
    });
    expect(saved).toEqual({
      summary: { beforeTokens: 160_000, afterTokens: 7_750, tokensSaved: 152_250 },
    });
    expect(saved?.totalCents).toBeUndefined();

    expect(
      computeReceiptSaved({
        receipt: receipt({ request: { url: "", headers: {}, body: "{}" } }),
      }),
    ).toBeUndefined();
  });

  it("gives no amount when no price is known, with tokens as the values", () => {
    const saved = computeReceiptSaved({
      receipt: receipt({
        provider: "openrouter",
        model: "anthropic/unknown",
        usage: {
          inputTokens: 0,
          cacheReadTokens: 1_000,
          cacheWriteTokens: 0,
          outputTokens: 10,
        },
      }),
      rounds: cleanedRound(20_000, 2_000),
      openRouterModels: [],
    });
    expect(saved?.cache).toEqual({ tokens: 1_000, reused: true });
    expect(saved?.cleaned?.tokensSaved).toBe(18_000);
    expect(saved?.cleaned?.cents).toBeUndefined();
    expect(saved?.totalCents).toBeUndefined();
  });

  it("never takes credit for caching on a non-Claude OpenRouter model", () => {
    expect(
      askedForCache({
        provider: "openrouter",
        model: "deepseek/deepseek-v4",
        request: {
          url: "",
          headers: {},
          body: '{"cache_control":{"type":"ephemeral"}}',
        },
      }),
    ).toBe(false);
    const saved = computeReceiptSaved({
      receipt: receipt({
        provider: "openrouter",
        model: "deepseek/deepseek-v4",
        usage: {
          inputTokens: 100_000,
          cacheReadTokens: 90_000,
          cacheWriteTokens: 0,
          outputTokens: 10,
        },
      }),
    });
    expect(saved).toBeUndefined();
  });

  it("prices Claude Haiku above 100,000 prompt tokens at the higher tier", () => {
    const saved = computeReceiptSaved({
      receipt: receipt({
        model: "claude-haiku-5-5",
        usage: {
          inputTokens: 0,
          cacheReadTokens: 60_000,
          cacheWriteTokens: 50_000,
          outputTokens: 100,
        },
      }),
      rounds: cleanedRound(110_000, 10_000),
    });
    // 60,000 × ($0.50 − $0.05)/M − 50,000 × ($0.625 − $0.50)/M = $0.02075 = 2.075¢.
    expect(saved?.cache?.cents).toBeCloseTo(2.075, 10);
    // 100,000 cleaned tokens at the over-100k cache-write price of $0.625/M = 6.25¢.
    expect(saved?.cleaned?.cents).toBeCloseTo(6.25, 10);
    expect(saved?.totalCents).toBeCloseTo(8.325, 10);
  });

  it("prices cleaned results at the input price when caching wasn't asked for", () => {
    const saved = computeReceiptSaved({
      receipt: receipt({
        provider: "deepseek",
        model: "deepseek-flash",
        startedAt: NOW,
        request: { url: "https://api.deepseek.com/chat/completions", headers: {}, body: "{}" },
        usage: { inputTokens: 10_000, cacheReadTokens: 0, outputTokens: 10 },
      }),
      rounds: cleanedRound(110_000, 10_000),
    });
    // 100,000 × $0.30/M at the peak input (cache miss) price = $0.03 = 3¢.
    expect(saved?.cleaned?.cents).toBeCloseTo(3, 10);
    expect(saved?.cache).toBeUndefined();
  });

  it("never changes Total", () => {
    const value = receipt({ cost: { actualCents: 0.32, priceFileDate: "2026-12-01" } });
    const before = costFor(value);
    const saved = computeReceiptSaved({
      receipt: value,
      rounds: cleanedRound(5_000, 1_000),
    });
    expect(saved).toBeDefined();
    expect(costFor({ ...value, saved })).toEqual(before);
  });
});
