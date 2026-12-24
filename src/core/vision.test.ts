import { describe, expect, it } from "vitest";
import { UNKNOWN_VISION_REASON, canSeeImages } from "./vision";

describe("canSeeImages", () => {
  it("allows Claude and Demo", () => {
    expect(canSeeImages({ provider: "anthropic", id: "claude-opus-5-5" }, {}).canSee).toBe(true);
    expect(canSeeImages({ provider: "demo", id: "grapple-demo" }, {}).canSee).toBe(true);
  });

  it("reads OpenRouter's architecture.input_modalities from the catalog", () => {
    const catalog = {
      openRouterModels: [
        { id: "vision/model", inputModalities: ["text", "image"] },
        { id: "text/model", inputModalities: ["text"] },
        { id: "unknown/model", inputModalities: null },
      ],
    };
    expect(canSeeImages({ provider: "openrouter", id: "vision/model" }, catalog).canSee).toBe(true);
    const textOnly = canSeeImages({ provider: "openrouter", id: "text/model" }, catalog);
    expect(textOnly.canSee).toBe(false);
    expect(textOnly.reason).not.toBe(UNKNOWN_VISION_REASON);
    expect(canSeeImages({ provider: "openrouter", id: "unknown/model" }, catalog)).toEqual({
      canSee: false,
      reason: UNKNOWN_VISION_REASON,
    });
    expect(canSeeImages({ provider: "openrouter", id: "missing/model" }, catalog)).toEqual({
      canSee: false,
      reason: UNKNOWN_VISION_REASON,
    });
  });

  it("reads Ollama's cached capabilities and says when they are unknown", () => {
    const catalog = { ollamaCapabilities: { "vision-model": ["completion", "vision"], "text-model": ["completion"] } };
    expect(canSeeImages({ provider: "ollama", id: "vision-model" }, catalog).canSee).toBe(true);
    expect(canSeeImages({ provider: "ollama-cloud", id: "vision-model" }, catalog).canSee).toBe(true);
    const textOnly = canSeeImages({ provider: "ollama", id: "text-model" }, catalog);
    expect(textOnly.canSee).toBe(false);
    expect(textOnly.reason).not.toBe(UNKNOWN_VISION_REASON);
    expect(canSeeImages({ provider: "ollama", id: "not-cached" }, catalog)).toEqual({
      canSee: false,
      reason: UNKNOWN_VISION_REASON,
    });
  });

  it("uses the exact unknown reason", () => {
    expect(UNKNOWN_VISION_REASON).toBe("Grapple can't tell if this model sees images.");
  });
});
