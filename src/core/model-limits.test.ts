import { describe, expect, it } from "vitest";
import { CLAUDE_MAX_OUTPUT_TOKENS, DEFAULT_MAX_TOKENS } from "./config";
import { maxOutputTokensFor } from "./model-limits";
import { parseModels } from "./openrouter-models";

describe("stage 35 fix: model output limits", () => {
  it("uses the Claude per-model table and the 16,384 fallback", () => {
    expect(CLAUDE_MAX_OUTPUT_TOKENS["claude-opus-5-5"]).toBe(128000);
    expect(CLAUDE_MAX_OUTPUT_TOKENS["claude-sonnet-5-5"]).toBe(128000);
    expect(CLAUDE_MAX_OUTPUT_TOKENS["claude-haiku-5-5"]).toBe(128000);
    expect(DEFAULT_MAX_TOKENS).toBe(16384);
    expect(maxOutputTokensFor({ provider: "anthropic", id: "claude-opus-5-5" })).toBe(128000);
    expect(maxOutputTokensFor({ provider: "ollama", id: "llama3.3:70b" })).toBe(16384);
  });

  it("reads OpenRouter top_provider.max_completion_tokens and falls back when unknown", () => {
    const models = parseModels(
      JSON.stringify({
        data: [
          {
            id: "acme/long",
            name: "Acme: Long",
            pricing: { prompt: "0.000001", completion: "0.000002" },
            top_provider: { max_completion_tokens: 64000 },
          },
          {
            id: "acme/unknown",
            name: "Acme: Unknown",
            pricing: { prompt: "0.000001", completion: "0.000002" },
          },
        ],
      }),
    );
    expect(models.find((model) => model.id === "acme/long")?.maxCompletionTokens).toBe(64000);
    expect(models.find((model) => model.id === "acme/unknown")?.maxCompletionTokens).toBeNull();
    expect(
      maxOutputTokensFor({ provider: "openrouter", id: "acme/long" }, models),
    ).toBe(64000);
    expect(
      maxOutputTokensFor({ provider: "openrouter", id: "acme/unknown" }, models),
    ).toBe(16384);
    expect(
      maxOutputTokensFor({ provider: "openrouter", id: "acme/missing" }, models),
    ).toBe(16384);
  });
});
