import { describe, expect, it } from "vitest";
import {
  OLLAMA_CLOUD_PRICES,
  isOffPeak,
  ollamaPriceKey,
} from "./ollama-cloud";

describe("the Ollama Cloud price file", () => {
  it("is dated and sourced", () => {
    expect(OLLAMA_CLOUD_PRICES.date).toBe("2026-12-02");
    expect(OLLAMA_CLOUD_PRICES.source).toBe("https://ollama.com/pricing");
    expect(OLLAMA_CLOUD_PRICES.peak).toEqual({ startUtcHour: 12, endUtcHour: 18 });
  });

  // The five rows the PM checked on 2026-12-02. If ollama.com/pricing has
  // changed, these numbers must be reported, not silently edited.
  it("matches the PM's checked rows exactly", () => {
    expect(OLLAMA_CLOUD_PRICES.models["gpt-oss:120b"]?.standard).toEqual({
      inputMicroUsdPerMTok: 150_000,
      cachedInputMicroUsdPerMTok: 14_000,
      outputMicroUsdPerMTok: 600_000,
    });
    expect(OLLAMA_CLOUD_PRICES.models["gpt-oss:20b"]?.standard).toEqual({
      inputMicroUsdPerMTok: 70_000,
      cachedInputMicroUsdPerMTok: 35_000,
      outputMicroUsdPerMTok: 300_000,
    });
    expect(OLLAMA_CLOUD_PRICES.models.gemma4?.standard).toEqual({
      inputMicroUsdPerMTok: 140_000,
      cachedInputMicroUsdPerMTok: 50_000,
      outputMicroUsdPerMTok: 400_000,
    });
    expect(OLLAMA_CLOUD_PRICES.models["deepseek-v4.1-flash"]?.standard).toEqual({
      inputMicroUsdPerMTok: 300_000,
      cachedInputMicroUsdPerMTok: 6_000,
      outputMicroUsdPerMTok: 1_200_000,
    });
    expect(OLLAMA_CLOUD_PRICES.models["deepseek-v4.1-flash"]?.offPeak).toEqual({
      inputMicroUsdPerMTok: 150_000,
      cachedInputMicroUsdPerMTok: 3_000,
      outputMicroUsdPerMTok: 600_000,
    });
  });
});

describe("ollamaPriceKey", () => {
  it("finds the exact name first", () => {
    expect(ollamaPriceKey("gpt-oss:120b")).toBe("gpt-oss:120b");
  });

  it("removes a -cloud or :cloud suffix", () => {
    expect(ollamaPriceKey("gpt-oss:120b-cloud")).toBe("gpt-oss:120b");
    expect(ollamaPriceKey("gemma4:cloud")).toBe("gemma4");
  });

  it("falls back to the part before the colon", () => {
    expect(ollamaPriceKey("gemma4:31b")).toBe("gemma4");
  });

  it("returns null for a model with no row", () => {
    expect(ollamaPriceKey("llama3.3:70b")).toBeNull();
    expect(ollamaPriceKey("not-a-model")).toBeNull();
  });
});

describe("isOffPeak", () => {
  it("is off-peak all day Saturday", () => {
    expect(isOffPeak("2026-12-05T14:00:00.000Z")).toBe(true);
  });

  it("is off-peak before noon on a weekday", () => {
    expect(isOffPeak("2026-12-07T11:59:00.000Z")).toBe(true);
  });

  it("is peak at noon on a weekday", () => {
    expect(isOffPeak("2026-12-07T12:00:00.000Z")).toBe(false);
  });

  it("is still peak one minute before six", () => {
    expect(isOffPeak("2026-12-07T17:59:00.000Z")).toBe(false);
  });

  it("is off-peak again at six", () => {
    expect(isOffPeak("2026-12-07T18:00:00.000Z")).toBe(true);
  });
});
