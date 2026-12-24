import { describe, expect, it } from "vitest";
import { costFor } from "./cost";
import { createReceipt, finishReceipt } from "./receipt";
import type { Receipt, ReceiptUsage } from "./types";

function deepseek(input: {
  model?: string;
  startedAt?: string;
  usage?: Partial<ReceiptUsage>;
} = {}): Receipt {
  const receipt = createReceipt({
    id: "receipt-deepseek",
    provider: "deepseek",
    model: input.model ?? "deepseek-flash",
    startedAt: input.startedAt ?? "2026-12-16T02:00:00.000Z",
    request: {
      url: "https://api.deepseek.com/chat/completions",
      headers: { "content-type": "application/json" },
      body: "{}",
    },
  });
  return {
    ...receipt,
    usage: {
      inputTokens: 1204,
      cacheReadTokens: 512,
      cacheMissTokens: 692,
      outputTokens: 388,
      reasoningTokens: 96,
      ...input.usage,
    } as ReceiptUsage,
  };
}

const PEAK = "2026-12-16T02:00:00.000Z";
const OFF_PEAK = "2026-12-16T05:00:00.000Z";

describe("DeepSeek cost", () => {
  it("prices deepseek-flash at peak and off-peak rates", () => {
    const peak = costFor(deepseek({ startedAt: PEAK }));
    expect(peak.kind).toBe("known");
    if (peak.kind !== "known") throw new Error("expected a known cost");
    // 512 × 6,000 + 692 × 300,000 + 388 × 1,200,000 = 676,272,000 units.
    expect(peak.cents).toBeCloseTo(0.0676272, 12);
    expect(peak.priceFileDate).toBe("2026-12-16");
    expect(peak.lines.map((line) => line.label)).toEqual(["Cache hit", "Cache miss", "Output"]);
    expect(peak.lines.map((line) => line.tokens)).toEqual([512, 692, 388]);
    expect(peak.lines[0]?.ratePerMTokUsd).toBe(0.006);

    const off = costFor(deepseek({ startedAt: OFF_PEAK }));
    if (off.kind !== "known") throw new Error("expected a known cost");
    expect(off.cents).toBeCloseTo(0.0338136, 12);
    expect(off.lines[0]?.ratePerMTokUsd).toBe(0.003);
  });

  it("prices deepseek-v4-pro at peak and off-peak rates", () => {
    const peak = costFor(deepseek({ model: "deepseek-v4-pro", startedAt: PEAK }));
    if (peak.kind !== "known") throw new Error("expected a known cost");
    // 512 × 44,000 + 692 × 1,320,000 + 388 × 3,960,000 = 2,472,448,000 units.
    expect(peak.cents).toBeCloseTo(0.2472448, 12);
    expect(peak.lines[1]?.ratePerMTokUsd).toBe(1.32);

    const off = costFor(deepseek({ model: "deepseek-v4-pro", startedAt: OFF_PEAK }));
    if (off.kind !== "known") throw new Error("expected a known cost");
    expect(off.cents).toBeCloseTo(0.1236224, 12);
    expect(off.lines[0]?.ratePerMTokUsd).toBe(0.022);
  });

  it("does not charge reasoning tokens again, since they are inside completion tokens", () => {
    const a = costFor(deepseek({ usage: { reasoningTokens: 0 } }));
    const b = costFor(deepseek({ usage: { reasoningTokens: 96 } }));
    expect(a).toEqual(b);
  });

  it("is unknown, not zero, when any count is missing", () => {
    for (const missing of [
      "inputTokens",
      "cacheReadTokens",
      "cacheMissTokens",
      "outputTokens",
    ] as const) {
      const receipt = deepseek();
      delete receipt.usage?.[missing];
      expect(costFor(receipt).kind, missing).toBe("unknown");
      expect(finishReceipt(receipt, "2026-12-16T02:00:04.000Z").cost, missing).toBeUndefined();
    }
  });

  it("is unknown for a model with no price row", () => {
    expect(costFor(deepseek({ model: "deepseek-unknown" })).kind).toBe("unknown");
  });

  it("writes the price date and actual cost on the finished receipt", () => {
    const finished = finishReceipt(deepseek({ startedAt: PEAK }), "2026-12-16T02:00:04.000Z");
    expect(finished.cost?.priceFileDate).toBe("2026-12-16");
    expect(finished.cost?.actualCents).toBeCloseTo(0.0676272, 12);
  });
});
