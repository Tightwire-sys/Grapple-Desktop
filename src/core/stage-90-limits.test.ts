import { describe, expect, it } from "vitest";
import {
  ANTHROPIC_MODELS,
  DEEPSEEK_MODELS,
  MIN_OUTPUT_TOKENS,
} from "./config";
import {
  chatSizeTokensForReceipt,
  contextWindowFor,
  effectiveMaxTokens,
  fitOutputTokens,
} from "./model-limits";
import { parseModels } from "./openrouter-models";
import type { Conversation, Receipt } from "./types";

const NOW = "2026-12-01T10:00:00.000Z";

describe("stage 90: model context windows", () => {
  it("gives every listed Claude direct and DeepSeek model 1,000,000 tokens", () => {
    for (const model of ANTHROPIC_MODELS) {
      expect(
        contextWindowFor({ provider: "anthropic", id: model.id }),
        model.id,
      ).toBe(1_000_000);
    }
    for (const model of DEEPSEEK_MODELS) {
      expect(
        contextWindowFor({ provider: "deepseek", id: model.id }),
        model.id,
      ).toBe(1_000_000);
    }
    expect(contextWindowFor({ provider: "anthropic", id: "unknown" })).toBeNull();
    expect(contextWindowFor({ provider: "deepseek", id: "unknown" })).toBeNull();
  });

  it("reads the smaller of OpenRouter's two context_length fields", () => {
    const models = parseModels(
      JSON.stringify({
        data: [
          {
            id: "acme/both",
            name: "Acme: Both",
            pricing: { prompt: "0.000001", completion: "0.000002" },
            context_length: 200_000,
            top_provider: { context_length: 128_000, max_completion_tokens: 16_000 },
          },
          {
            id: "acme/top-only",
            name: "Acme: Top",
            pricing: { prompt: "0.000001", completion: "0.000002" },
            top_provider: { context_length: 64_000 },
          },
          {
            id: "acme/base-only",
            name: "Acme: Base",
            pricing: { prompt: "0.000001", completion: "0.000002" },
            context_length: 32_000,
          },
          {
            id: "acme/none",
            name: "Acme: None",
            pricing: { prompt: "0.000001", completion: "0.000002" },
          },
        ],
      }),
    );
    expect(contextWindowFor({ provider: "openrouter", id: "acme/both" }, models)).toBe(128_000);
    expect(contextWindowFor({ provider: "openrouter", id: "acme/top-only" }, models)).toBe(64_000);
    expect(contextWindowFor({ provider: "openrouter", id: "acme/base-only" }, models)).toBe(32_000);
    expect(contextWindowFor({ provider: "openrouter", id: "acme/none" }, models)).toBeNull();
    expect(contextWindowFor({ provider: "openrouter", id: "acme/missing" }, models)).toBeNull();
    expect(contextWindowFor({ provider: "openrouter", id: "acme/both" }, { openRouterModels: models })).toBe(128_000);
  });

  it("leaves Ollama, local or cloud, unknown", () => {
    expect(contextWindowFor({ provider: "ollama", id: "llama3.3:70b" })).toBeNull();
    expect(contextWindowFor({ provider: "ollama-cloud", id: "beam" })).toBeNull();
    expect(contextWindowFor({ provider: "demo", id: "grapple-demo" })).toBeNull();
  });

  it("computes chat size from the newest reply's last call prompt plus output", () => {
    const receipt: Receipt = {
      id: "r1",
      provider: "anthropic",
      model: "claude-sonnet-5-5",
      startedAt: NOW,
      finishedAt: NOW,
      request: { url: "", headers: {}, body: "{}" },
      response: { status: 200 },
      calls: [
        {
          request: { url: "", headers: {}, body: "{}" },
          response: { status: 200 },
          usage: { inputTokens: 100, cacheReadTokens: 900, cacheWriteTokens: 50, outputTokens: 10 },
          startedAt: NOW,
          finishedAt: NOW,
        },
        {
          request: { url: "", headers: {}, body: "{}" },
          response: { status: 200 },
          usage: { inputTokens: 200, cacheReadTokens: 1_800, cacheWriteTokens: 100, outputTokens: 25 },
          startedAt: NOW,
          finishedAt: NOW,
        },
      ],
    };
    expect(chatSizeTokensForReceipt(receipt)).toBe(200 + 1_800 + 100 + 25);
  });
});

describe("stage 90: leaving room for the answer", () => {
  it("lowers max output only when prompt plus max passes the limit, never below 1,024", () => {
    expect(fitOutputTokens({ limit: 100_000, promptTokens: 50_000, maxOutputTokens: 10_000 })).toBe(10_000);
    expect(fitOutputTokens({ limit: 100_000, promptTokens: 95_000, maxOutputTokens: 10_000 })).toBe(5_000);
    expect(fitOutputTokens({ limit: 100_000, promptTokens: 99_500, maxOutputTokens: 10_000 })).toBe(MIN_OUTPUT_TOKENS);
    expect(fitOutputTokens({ limit: null, promptTokens: 99_500, maxOutputTokens: 10_000 })).toBe(10_000);
  });

  it("applies the limit to a whole conversation estimate", () => {
    const conversation: Conversation = {
      id: "c1",
      title: "Long",
      model: { provider: "anthropic", id: "claude-sonnet-5-5" },
      messages: [
        { id: "u1", role: "user", text: "a".repeat(40_000), createdAt: NOW },
      ],
    };
    // ~10,000 tokens of prompt; 1M limit leaves plenty of room, so the body is unchanged.
    expect(effectiveMaxTokens(conversation, undefined, 16_384)).toBe(16_384);
    const smallLimit: Parameters<typeof effectiveMaxTokens>[1] = [
      { id: "x", contextLength: 12_000 },
    ];
    const small: Conversation = { ...conversation, model: { provider: "openrouter", id: "x" } };
    const tokens = effectiveMaxTokens(small, smallLimit, 16_384);
    expect(tokens).toBeGreaterThanOrEqual(MIN_OUTPUT_TOKENS);
    expect(tokens).toBeLessThan(16_384);
    expect(
      effectiveMaxTokens(
        { ...small, messages: [{ id: "u1", role: "user", text: "short", createdAt: NOW }] },
        [{ id: "x", contextLength: 500_000 }],
        16_384,
      ),
    ).toBe(16_384);
  });
});
