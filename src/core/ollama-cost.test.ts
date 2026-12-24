import { describe, expect, it } from "vitest";
import { costFor, formatEstimateCents } from "./cost";
import { createReceipt, finishReceipt } from "./receipt";
import type { Receipt } from "./types";

function ollama(input: {
  provider?: "ollama" | "ollama-cloud";
  model?: string;
  startedAt?: string;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
} = {}): Receipt {
  return createReceipt({
    id: "receipt-ollama",
    provider: input.provider ?? "ollama-cloud",
    model: input.model ?? "gpt-oss:120b",
    startedAt: input.startedAt ?? "2026-12-02T10:00:00.000Z",
    request: {
      url: "https://ollama.com/api/chat",
      headers: { "content-type": "application/json" },
      body: "{}",
    },
  });
}

function withUsage(receipt: Receipt, usage: Receipt["usage"]): Receipt {
  return { ...receipt, usage };
}

const USAGE = { inputTokens: 1204, outputTokens: 388 };

describe("Ollama cost on a receipt", () => {
  it("is Free for a model that ran on this Mac", () => {
    const receipt = withUsage(
      ollama({ provider: "ollama", model: "llama3.3:70b" }),
      USAGE,
    );
    expect(receipt.ranOn).toBe("this-mac");
    expect(costFor(receipt)).toMatchObject({ kind: "free", reason: "this-mac" });
  });

  it("estimates gpt-oss:120b at 1,204 in and 388 out", () => {
    const receipt = withUsage(ollama(), USAGE);
    const cost = costFor(receipt);
    expect(cost.kind).toBe("known");
    if (cost.kind !== "known") throw new Error("expected a known cost");
    expect(cost.approximate).toBe(true);
    // 1,204 × 150,000 + 388 × 600,000 = 413,400,000 units = $0.0004134.
    expect(cost.cents).toBeCloseTo(0.04134, 12);
    expect(formatEstimateCents(cost.cents)).toBe("0.04¢");
  });

  it("uses the off-peak rates on a weekend only when the model has them", () => {
    const receipt = withUsage(
      ollama({
        model: "deepseek-v4.1-flash",
        startedAt: "2026-12-05T14:00:00.000Z",
      }),
      USAGE,
    );
    const cost = costFor(receipt);
    if (cost.kind !== "known") throw new Error("expected a known cost");
    // 1,204 × 150,000 + 388 × 600,000 = 413,400,000, the off-peak row.
    expect(cost.cents).toBeCloseTo(0.04134, 12);
    expect(finishReceipt(receipt, "2026-12-05T14:00:03.000Z").estimate).toEqual({
      priceDate: "2026-12-02",
      offPeak: true,
    });
  });

  it("keeps the standard rate for a model with no off-peak row", () => {
    const receipt = withUsage(
      ollama({ model: "gpt-oss:120b", startedAt: "2026-12-05T14:00:00.000Z" }),
      USAGE,
    );
    const finished = finishReceipt(receipt, "2026-12-05T14:00:03.000Z");
    expect(finished.estimate).toEqual({ priceDate: "2026-12-02", offPeak: false });
    expect(finished.cost?.estimatedCents).toBeCloseTo(0.04134, 12);
  });

  it("estimates a cloud model run through this Mac", () => {
    const receipt = withUsage(ollama({ provider: "ollama", model: "gpt-oss:120b-cloud" }), USAGE);
    expect(receipt.ranOn).toBe("ollama-cloud");
    const cost = costFor(receipt);
    expect(cost.kind).toBe("known");
    if (cost.kind !== "known") throw new Error("expected a known cost");
    expect(cost.cents).toBeCloseTo(0.04134, 12);
  });

  it("charges cached input at the cached rate and the rest at the input rate", () => {
    const receipt = withUsage(
      ollama({ model: "gpt-oss:120b" }),
      { inputTokens: 1204, outputTokens: 388, cacheReadTokens: 512 },
    );
    const cost = costFor(receipt);
    if (cost.kind !== "known") throw new Error("expected a known cost");
    // 692 × 150,000 + 512 × 14,000 + 388 × 600,000 = 343,768,000 units.
    expect(cost.cents).toBeCloseTo(0.0343768, 12);
  });

  it("is unknown with a reason when Ollama lists no price", () => {
    const receipt = withUsage(ollama({ model: "llama3.3:70b" }), USAGE);
    expect(costFor(receipt)).toEqual({
      kind: "unknown",
      reason: "Ollama hasn't listed a price for this model yet.",
    });
  });

  it("is unknown, not zero, when the token counts are incomplete", () => {
    const receipt = withUsage(ollama(), { inputTokens: 1204 });
    expect(costFor(receipt).kind).toBe("unknown");
  });
});

describe("formatEstimateCents", () => {
  it("rounds an estimate between a hundredth and one cent to two decimals", () => {
    expect(formatEstimateCents(0.04134)).toBe("0.04¢");
    expect(formatEstimateCents(0.02067)).toBe("0.02¢");
  });

  it("keeps the existing precision for very small and larger amounts", () => {
    expect(formatEstimateCents(0.00086)).toBe("0.00086¢");
    expect(formatEstimateCents(0.63)).toBe("0.63¢");
  });
});
