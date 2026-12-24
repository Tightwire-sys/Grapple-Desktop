import { describe, expect, it } from "vitest";
import { DEEPSEEK_PRICING_URL } from "../config";
import { DEEPSEEK_PRICES, isDeepSeekPeak } from "./deepseek";

describe("the DeepSeek price file", () => {
  it("is dated and sourced", () => {
    expect(DEEPSEEK_PRICES.date).toBe("2026-12-16");
    expect(DEEPSEEK_PRICES.source).toBe(DEEPSEEK_PRICING_URL);
  });

  it("holds the four SPEC section 10 rate rows exactly", () => {
    expect(DEEPSEEK_PRICES.models["deepseek-flash"]).toEqual({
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
    });
    expect(DEEPSEEK_PRICES.models["deepseek-v4-pro"]).toEqual({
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
    });
  });
});

describe("isDeepSeekPeak", () => {
  // 2026-12-07 is a Monday; 2026-12-05 is a Saturday.
  it("checks the weekday boundaries in UTC", () => {
    const cases: Array<[string, boolean]> = [
      ["2026-12-07T00:59:00.000Z", false],
      ["2026-12-07T01:00:00.000Z", true],
      ["2026-12-07T03:59:00.000Z", true],
      ["2026-12-07T04:00:00.000Z", false],
      ["2026-12-07T05:59:00.000Z", false],
      ["2026-12-07T06:00:00.000Z", true],
      ["2026-12-07T09:59:00.000Z", true],
      ["2026-12-07T10:00:00.000Z", false],
    ];
    for (const [iso, peak] of cases) {
      expect(isDeepSeekPeak(iso), iso).toBe(peak);
    }
  });

  it("is off-peak at those same hours on a Saturday", () => {
    for (const hour of ["00:59", "01:00", "03:59", "04:00", "05:59", "06:00", "09:59", "10:00"]) {
      expect(isDeepSeekPeak(`2026-12-05T${hour}:00.000Z`), hour).toBe(false);
    }
  });

  it("treats an unreadable timestamp as peak so cost is never understated", () => {
    expect(isDeepSeekPeak("not-a-date")).toBe(true);
  });
});
