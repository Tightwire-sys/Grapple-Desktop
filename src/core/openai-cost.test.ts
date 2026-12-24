import { describe, expect, it } from "vitest";
import { OPENAI_PRICING_URL } from "./config";
import { costFor, receiptCallAsReceipt, receiptCostSummary } from "./cost";
import { OPENAI_LONG_PROMPT_TOKENS, OPENAI_PRICES } from "./prices/openai";
import type { Receipt, ReceiptCall, ReceiptUsage } from "./types";

const NOW = "2026-12-23T10:00:00.000Z";

function receipt(input: {
  model?: string;
  usage?: Partial<ReceiptUsage>;
  calls?: ReceiptCall[];
} = {}): Receipt {
  return {
    id: "r1",
    provider: "openai",
    model: input.model ?? "gpt-6.2-sol",
    startedAt: NOW,
    finishedAt: NOW,
    request: { url: "https://api.openai.com/v1/responses", headers: {}, body: "{}" },
    response: { status: 200 },
    ...(input.usage === undefined ? {} : { usage: input.usage as ReceiptUsage }),
    ...(input.calls === undefined ? {} : { calls: input.calls }),
  };
}

function call(usage: ReceiptUsage, _index: number): ReceiptCall {
  return {
    request: { url: "https://api.openai.com/v1/responses", headers: {}, body: "{}" },
    response: { status: 200 },
    usage,
    startedAt: NOW,
    finishedAt: NOW,
    cost: { actualCents: 0, priceFileDate: OPENAI_PRICES.date },
  };
}

function known(input: Parameters<typeof receipt>[0]) {
  const cost = costFor(receipt(input));
  if (cost.kind !== "known") throw new Error(`expected known, got ${cost.kind}`);
  return cost;
}

describe("the OpenAI price file", () => {
  it("lists the dated rates in integer micro-USD", () => {
    expect(OPENAI_PRICES.date).toBe("2026-12-23");
    expect(OPENAI_PRICES.source).toBe(OPENAI_PRICING_URL);
    expect(OPENAI_LONG_PROMPT_TOKENS).toBe(272_000);
    expect(OPENAI_PRICES.models).toEqual({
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
    });
  });
});

describe("OpenAI cost", () => {
  it("prices each model at its input and output list prices", () => {
    expect(
      known({ model: "gpt-6.3-astra", usage: { inputTokens: 100_000, outputTokens: 100_000 } })
        .cents,
    ).toBe(480);
    expect(
      known({ model: "gpt-6.2-sol", usage: { inputTokens: 100_000, outputTokens: 100_000 } })
        .cents,
    ).toBe(120);
    expect(
      known({ model: "gpt-6.1-terra", usage: { inputTokens: 100_000, outputTokens: 100_000 } })
        .cents,
    ).toBe(60);
    expect(
      known({ model: "gpt-6-luna", usage: { inputTokens: 100_000, outputTokens: 100_000 } })
        .cents,
    ).toBe(6);
  });

  it("prices cache reads and writes and subtracts both from Input", () => {
    const cost = known({
      model: "gpt-6.2-sol",
      usage: {
        inputTokens: 100_000,
        cacheReadTokens: 40_000,
        cacheWriteTokens: 10_000,
        outputTokens: 0,
      },
    });
    expect(cost.cents).toBeCloseTo(12.9, 12);
    const byLabel = Object.fromEntries(cost.lines.map((line) => [line.label, line]));
    expect(byLabel.Input?.tokens).toBe(50_000);
    expect(byLabel.Input?.ratePerMTokUsd).toBe(2);
    expect(byLabel["Cache read"]?.tokens).toBe(40_000);
    expect(byLabel["Cache read"]?.ratePerMTokUsd).toBe(0.1);
    expect(byLabel["Cache write"]?.tokens).toBe(10_000);
    expect(byLabel["Cache write"]?.ratePerMTokUsd).toBe(2.5);
    expect(byLabel.Output?.tokens).toBe(0);
    const clamped = known({
      usage: { inputTokens: 100, cacheReadTokens: 80, cacheWriteTokens: 50, outputTokens: 0 },
    });
    expect(clamped.lines.find((line) => line.label === "Input")?.tokens).toBe(0);
  });

  it("doubles input and cache and multiplies output by 1.5 only over 272,000 tokens", () => {
    const short = known({
      model: "gpt-6.2-sol",
      usage: { inputTokens: 272_000, outputTokens: 1_000 },
    });
    expect(short.cents).toBeCloseTo(55.4, 12);
    expect(short.rateKind).toBeUndefined();
    expect(short.lines.find((line) => line.label === "Input")?.ratePerMTokUsd).toBe(2);

    const long = known({
      model: "gpt-6.2-sol",
      usage: { inputTokens: 272_001, outputTokens: 1_000 },
    });
    expect(long.cents).toBeCloseTo(110.3004, 12);
    expect(long.rateKind).toBe("long");
    expect(long.lines.find((line) => line.label === "Input")?.ratePerMTokUsd).toBe(4);
    expect(long.lines.find((line) => line.label === "Output")?.ratePerMTokUsd).toBe(15);

    const longCache = known({
      model: "gpt-6.2-sol",
      usage: {
        inputTokens: 272_001,
        cacheReadTokens: 100_000,
        cacheWriteTokens: 1_000,
        outputTokens: 0,
      },
    });
    expect(longCache.cents).toBeCloseTo(70.9004, 12);
    const byLabel = Object.fromEntries(longCache.lines.map((line) => [line.label, line]));
    expect(byLabel["Cache read"]?.ratePerMTokUsd).toBe(0.2);
    expect(byLabel["Cache write"]?.ratePerMTokUsd).toBe(5);
  });

  it("prices a reply call by call, sums it, and marks mixed rates", () => {
    const shortCall = call({ inputTokens: 100_000, outputTokens: 100 }, 0);
    const longCall = call({ inputTokens: 300_000, outputTokens: 100 }, 1);
    const cost = known({ calls: [shortCall, longCall] });
    expect(cost.cents).toBeCloseTo(140.25, 12);
    expect(cost.rateKind).toBe("mixed");
    expect(cost.lines.find((line) => line.label === "Input")?.tokens).toBe(400_000);
    expect(cost.lines.find((line) => line.label === "Output")?.tokens).toBe(200);
    const summary = receiptCostSummary(receipt({ calls: [shortCall, longCall] }));
    expect(summary.knownCents).toBeCloseTo(140.25, 12);
    expect(summary.unknown).toBe(false);

    const allLong = known({
      calls: [
        call({ inputTokens: 300_000, outputTokens: 100 }, 0),
        call({ inputTokens: 400_000, outputTokens: 100 }, 1),
      ],
    });
    expect(allLong.rateKind).toBe("long");
    expect(allLong.cents).toBeCloseTo(
      (
        [
          { inputTokens: 300_000, outputTokens: 100 },
          { inputTokens: 400_000, outputTokens: 100 },
        ] as ReceiptUsage[]
      ).reduce((sum, usage) => {
        const part = costFor({
          ...receipt({}),
          usage,
        });
        return sum + (part.kind === "known" ? part.cents : 0);
      }, 0),
      10,
    );
  });

  it("charges $0.01 a web search and adds it to the total", () => {
    const cost = known({
      model: "gpt-6.1-terra",
      usage: { inputTokens: 1_000, outputTokens: 500, webSearchRequests: 3 },
    });
    expect(cost.cents).toBeCloseTo(3.35, 12);
    expect(cost.webSearch).toEqual({ count: 3, unitUsd: 0.01, cents: 3 });
  });

  it("shows unknown when usage is missing or incomplete", () => {
    expect(costFor(receipt()).kind).toBe("unknown");
    expect(costFor(receipt({ usage: { inputTokens: 10 } })).kind).toBe("unknown");
    expect(costFor(receipt({ usage: { outputTokens: 10 } })).kind).toBe("unknown");
    const part = receiptCallAsReceipt(receipt(), call({ inputTokens: 10, outputTokens: 1 }, 0));
    expect(costFor(part).kind).toBe("known");
  });
});
