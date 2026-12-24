import { describe, expect, it } from "vitest";
import { costFor, formatCents } from "./cost";
import { ANTHROPIC_PRICES } from "./prices/anthropic";
import { finishReceipt } from "./receipt";
import type { Receipt, ReceiptUsage } from "./types";

const NOW = "2026-12-01T10:00:00.000Z";

function receipt(input: {
  provider?: Receipt["provider"];
  model?: string;
  usage?: ReceiptUsage;
}): Receipt {
  return {
    id: "receipt-1",
    provider: input.provider ?? "anthropic",
    model: input.model ?? "claude-haiku-5-5",
    startedAt: NOW,
    request: { url: "https://api.anthropic.com/v1/messages", headers: {}, body: "" },
    response: { status: 200, stopReason: "end_turn" },
    ...(input.usage ? { usage: input.usage } : {}),
  };
}

function known(input: Parameters<typeof receipt>[0]) {
  const result = costFor(receipt(input));
  if (result.kind !== "known") {
    throw new Error(`expected a known cost, got ${result.kind}`);
  }
  return result;
}

describe("price file", () => {
  it("is dated and sourced", () => {
    expect(ANTHROPIC_PRICES.date).toBe("2026-12-23");
    expect(ANTHROPIC_PRICES.source).toBe(
      "https://platform.claude.com/docs/en/about-claude/pricing",
    );
  });

  it("holds the Opus and Sonnet rates in integer micro-USD per million tokens", () => {
    expect(ANTHROPIC_PRICES.models["claude-opus-5-5"]).toEqual({
      upTo100k: {
        inputMicroUsdPerMTok: 4_000_000,
        outputMicroUsdPerMTok: 20_000_000,
        cacheWriteMicroUsdPerMTok: 5_000_000,
        cacheReadMicroUsdPerMTok: 200_000,
      },
    });
    expect(ANTHROPIC_PRICES.models["claude-sonnet-5-5"]).toEqual({
      upTo100k: {
        inputMicroUsdPerMTok: 2_000_000,
        outputMicroUsdPerMTok: 10_000_000,
        cacheWriteMicroUsdPerMTok: 2_500_000,
        cacheReadMicroUsdPerMTok: 100_000,
      },
    });
  });

  it("holds both Haiku tiers", () => {
    expect(ANTHROPIC_PRICES.models["claude-haiku-5-5"]).toEqual({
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
    });
  });
});

describe("costFor", () => {
  it("prices the first real call: Haiku, 16 in, 14 out", () => {
    const result = known({ usage: { inputTokens: 16, outputTokens: 14 } });
    expect(result.cents).toBe(0.00086);
    expect(formatCents(result.cents)).toBe("0.00086¢");
    expect(result.approximate).toBe(false);
    expect(result.priceFileDate).toBe("2026-12-23");
  });

  it("prices Opus, 1,000 in and 500 out", () => {
    const result = known({
      model: "claude-opus-5-5",
      usage: { inputTokens: 1_000, outputTokens: 500 },
    });
    expect(result.cents).toBe(1.4);
    expect(formatCents(result.cents)).toBe("1.40¢");
  });

  it("prices a Sonnet cache read as its own line", () => {
    const result = known({
      model: "claude-sonnet-5-5",
      usage: { inputTokens: 2_000, cacheReadTokens: 50_000, outputTokens: 1_000 },
    });
    expect(result.cents).toBe(1.9);
    expect(formatCents(result.cents)).toBe("1.90¢");
    expect(result.lines.map((line) => line.label)).toEqual(["Input", "Cache read", "Output"]);
  });

  it("keeps Haiku at the lower tier at exactly 100,000 prompt tokens", () => {
    const result = known({ usage: { inputTokens: 100_000, outputTokens: 0 } });
    expect(result.cents).toBe(1);
    expect(formatCents(result.cents)).toBe("1.00¢");
  });

  it("moves Haiku to the upper tier when cache reads push the prompt over 100,000", () => {
    const result = known({
      usage: { inputTokens: 90_000, cacheReadTokens: 20_000, outputTokens: 1_000 },
    });
    expect(result.cents).toBe(4.85);
    expect(formatCents(result.cents)).toBe("4.85¢");
  });

  it("prices cache writes at the 5-minute rate and marks the cost approximate", () => {
    const result = known({
      model: "claude-opus-5-5",
      usage: { inputTokens: 10, cacheWriteTokens: 1_000, outputTokens: 10 },
    });
    expect(result.cents).toBe(0.524);
    expect(formatCents(result.cents)).toBe("0.52¢");
    expect(result.approximate).toBe(true);
    expect(result.lines.map((line) => line.label)).toEqual(["Input", "Cache write", "Output"]);
  });

  it("omits cache lines whose count is zero", () => {
    const result = known({
      usage: { inputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 5 },
    });
    expect(result.lines.map((line) => line.label)).toEqual(["Input", "Output"]);
    expect(result.approximate).toBe(false);
  });

  it("sums integer units and divides once", () => {
    const result = known({
      model: "claude-sonnet-5-5",
      usage: { inputTokens: 2_000, cacheReadTokens: 50_000, outputTokens: 1_000 },
    });
    const units = result.lines.reduce((sum, line) => sum + line.units, 0);
    expect(units).toBe(19_000_000_000);
    expect(result.cents).toBe(units / 10_000_000_000);
    expect(result.lines).toEqual([
      { label: "Input", tokens: 2_000, ratePerMTokUsd: 2, units: 4_000_000_000, cents: 0.4 },
      {
        label: "Cache read",
        tokens: 50_000,
        ratePerMTokUsd: 0.1,
        units: 5_000_000_000,
        cents: 0.5,
      },
      { label: "Output", tokens: 1_000, ratePerMTokUsd: 10, units: 10_000_000_000, cents: 1 },
    ]);
  });

  it("is unknown, never zero, when the output count is missing", () => {
    expect(costFor(receipt({ usage: { inputTokens: 16 } }))).toEqual({
      kind: "unknown",
      reason: "The provider didn't report all token counts, so the cost is unknown.",
    });
  });

  it("is unknown when no usage arrived at all", () => {
    expect(costFor(receipt({}))).toEqual({
      kind: "unknown",
      reason: "The provider didn't report all token counts, so the cost is unknown.",
    });
  });

  it("is free for the demo", () => {
    expect(costFor(receipt({ provider: "demo", model: "grapple-demo" }))).toEqual({
      kind: "free",
      reason: "demo",
    });
    expect(
      costFor(receipt({ provider: "demo", model: "grapple-demo", usage: { inputTokens: 5 } })),
    ).toEqual({ kind: "free", reason: "demo" });
  });

  it("is unknown for a model with no price", () => {
    expect(
      costFor(receipt({ model: "claude-x", usage: { inputTokens: 10, outputTokens: 10 } })),
    ).toEqual({
      kind: "unknown",
      reason: "No price is known for this model.",
    });
  });
});

describe("formatCents", () => {
  it.each([
    [0, "0¢"],
    [0.00086, "0.00086¢"],
    [0.3, "0.3¢"],
    [0.012, "0.012¢"],
    [1.4, "1.40¢"],
    [4.85, "4.85¢"],
    [1234.5, "1,234.50¢"],
  ] as const)("formats %s as %s", (cents, expected) => {
    expect(formatCents(cents)).toBe(expected);
  });
});

describe("finishReceipt prices the reply it finishes", () => {
  it("stores the actual cents and the price file date", () => {
    const finished = finishReceipt(
      receipt({ usage: { inputTokens: 16, outputTokens: 14 } }),
      "2026-12-01T10:00:00.800Z",
    );
    expect(finished.cost).toEqual({ actualCents: 0.00086, priceFileDate: "2026-12-23" });
  });

  it("leaves cost unset when the counts are incomplete", () => {
    const finished = finishReceipt(
      receipt({ usage: { inputTokens: 16 } }),
      "2026-12-01T10:00:00.800Z",
    );
    expect(finished.cost).toBeUndefined();
  });

  it("stores the demo cost as zero", () => {
    const finished = finishReceipt(
      receipt({ provider: "demo", model: "grapple-demo", usage: { inputTokens: 5 } }),
      "2026-12-01T10:00:00.800Z",
    );
    expect(finished.cost).toEqual({ actualCents: 0, priceFileDate: "demo" });
  });
});
