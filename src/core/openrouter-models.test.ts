import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  formatPrice,
  makerIcon,
  parseModels,
  searchModels,
} from "./openrouter-models";

function fixture(name: string): string {
  return readFileSync(new URL(`../../tests/fixtures/openrouter/${name}`, import.meta.url), "utf8");
}

describe("parseModels", () => {
  const models = parseModels(fixture("models.json"));

  it("keeps about 40 models from many makers and drops dynamic prices", () => {
    expect(models.length).toBeGreaterThanOrEqual(39);
    expect(models.some((model) => model.id === "~unbiased/pareto-latest")).toBe(false);
  });

  it("strips a leading Maker: from the name", () => {
    expect(models.find((model) => model.id === "openai/gpt-6.2-astra-pro")?.name).toBe(
      "GPT-6.2 Astra Pro",
    );
    expect(models.find((model) => model.id === "deepseek/deepseek-v4.1-flash-1017")?.name).toBe(
      "DeepSeek V4.1 Flash 1017",
    );
  });

  it("turns USD per token into USD per million", () => {
    const claude = models.find((model) => model.id === "anthropic/claude-fable-5.2");
    expect(claude?.inUsdPerM).toBeCloseTo(8, 10);
    expect(claude?.outUsdPerM).toBeCloseTo(40, 10);
    const free = models.find((model) => model.id === "nvidia/nemotron-3.5-super-vl:free");
    expect(free?.inUsdPerM).toBe(0);
    expect(free?.outUsdPerM).toBe(0);
  });

  it("keeps explicit null, a missing list and no reasoning object apart", () => {
    const parsed = parseModels(
      JSON.stringify({
        data: [
          {
            id: "acme/explicit-null",
            pricing: { prompt: "0.000001", completion: "0.000002" },
            supported_parameters: ["reasoning"],
            reasoning: { supported_efforts: null },
          },
          {
            id: "acme/missing-list",
            pricing: { prompt: "0.000001", completion: "0.000002" },
            supported_parameters: ["reasoning"],
            reasoning: { default_effort: "high" },
          },
          {
            id: "acme/no-reasoning",
            pricing: { prompt: "0.000001", completion: "0.000002" },
            supported_parameters: ["reasoning"],
          },
        ],
      }),
    );
    expect(parsed[0]?.reasoning?.supportedEfforts).toBeNull();
    expect(parsed[1]?.reasoning?.supportedEfforts).toBeUndefined();
    expect(parsed[2]?.reasoning).toBeUndefined();
  });

  it("returns an empty list for a malformed payload", () => {
    expect(parseModels("not json")).toEqual([]);
    expect(parseModels("{}")).toEqual([]);
  });
});

describe("searchModels", () => {
  const models = parseModels(fixture("models.json"));

  it("matches every word case-insensitively in the name or the id", () => {
    const deep = searchModels(models, "DEEP");
    expect(deep.length).toBeGreaterThan(0);
    expect(deep.every((model) => `${model.name} ${model.id}`.toLowerCase().includes("deep"))).toBe(
      true,
    );
    const ids = searchModels(models, "deepseek flash").map((model) => model.id);
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.every((id) => id.includes("deepseek") && id.includes("flash"))).toBe(true);
  });

  it("returns everything for an empty query", () => {
    expect(searchModels(models, "  ")).toEqual(models);
  });
});

describe("formatPrice", () => {
  it("matches the three examples in the brief", () => {
    expect(formatPrice(2, 10)).toBe("$2 / $10");
    expect(formatPrice(0.27, 1.1)).toBe("$0.27 / $1.10");
    expect(formatPrice(0, 0)).toBe("Free");
    expect(formatPrice(0.1, 0.5)).toBe("$0.10 / $0.50");
  });
});

describe("makerIcon", () => {
  const expected: Array<[string, string]> = [
    ["anthropic/claude-fable-5.2", "anthropic"],
    ["openai/gpt-6.2-astra-pro", "openai"],
    ["google/gemini-4-neon", "google"],
    ["deepseek/deepseek-v4.1-flash-1017", "deepseek"],
    ["qwen/qwen4-max", "qwen"],
    ["z-ai/glm-5.4", "zai"],
    ["tencent/hy4", "tencent_hunyuan"],
    ["minimax/minimax-m3", "minimax"],
    ["moonshotai/kimi-k3.1-pro", "moonshot"],
    ["nvidia/nemotron-3.5-super-vl", "nvidia"],
    ["meta-llama/llama-4-maverick", "meta_ai"],
    ["meta/muse-ember", "meta_ai"],
    ["xiaomi/mimo-v2.6-pro-ultraspeed", "xiaomi_mimo"],
    ["mistralai/mistral-large-4-0", "mistral"],
    ["stepfun/step-5", "stepfun"],
    ["stepfun-ai/step-5", "stepfun"],
    ["baidu/ernie-light-dt-1.0-intl", "baidu_ernie"],
    ["cohere/command-a", "cohere"],
    ["upstage/solar-pro-4-contributor", "upstage"],
    ["bytedance-seed/seed-2.1-turbo", "bytedance_seed"],
    ["bytedance/ui-tars-1.5-7b", "bytedance_seed"],
    ["x-ai/grok-4.7", "xai"],
    ["perplexity/sonar-pro-search", "perplexity"],
  ];

  it("maps every prefix the brief lists", () => {
    for (const [id, icon] of expected) expect(makerIcon(id)).toBe(icon);
  });

  it("returns the chip for an unknown maker", () => {
    expect(makerIcon("acme/foo-1")).toBe("model-16");
    expect(makerIcon("no-slash")).toBe("model-16");
  });
});
