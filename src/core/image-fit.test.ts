import { describe, expect, it } from "vitest";
import {
  CLAUDE_HIGH_RES_MODELS,
  IMAGE_FIT,
} from "./config";
import { fitSize, imageFitKey, imageMaxBytes } from "./image-fit";
import { isAnimatedGif } from "./images";

describe("fitSize", () => {
  it("matches Claude's docs example: 1920×1080 on the standard tier becomes 1456×819", () => {
    expect(fitSize(1920, 1080, "anthropic", "claude-sonnet-4-6", 1)).toEqual({
      width: 1456,
      height: 819,
    });
  });

  it("uses the high-resolution tier for listed and unlisted models", () => {
    expect((CLAUDE_HIGH_RES_MODELS as readonly string[]).includes("claude-opus-5-5")).toBe(true);
    expect(fitSize(1920, 1080, "anthropic", "claude-opus-5-5", 1)).toBeNull();
    expect(fitSize(3840, 2160, "anthropic", "claude-opus-5-5", 1)).toEqual({
      width: 2576,
      height: 1449,
    });
    expect(fitSize(3840, 2160, "anthropic", "not-in-config", 1)).toEqual({
      width: 2576,
      height: 1449,
    });
  });

  it("keeps the aspect ratio, rounds down, and never upscales", () => {
    expect(fitSize(1080, 1920, "anthropic", "claude-sonnet-4-6", 1)).toEqual({
      width: 819,
      height: 1456,
    });
    expect(fitSize(200, 200, "anthropic", "claude-sonnet-4-6", 1)).toBeNull();
    expect(fitSize(3000, 1000, "openrouter", "acme/vision", 1)).toEqual({
      width: 2048,
      height: 682,
    });
  });

  it("fits OpenRouter to a 2048 px long edge and leaves Ollama and Demo alone", () => {
    expect(fitSize(4000, 3000, "openrouter", "acme/vision", 1)).toEqual({
      width: 2048,
      height: 1536,
    });
    expect(fitSize(3000, 4000, "openrouter", "acme/vision", 1)).toEqual({
      width: 1536,
      height: 2048,
    });
    expect(fitSize(2048, 2048, "openrouter", "acme/vision", 1)).toBeNull();
    expect(fitSize(8000, 8000, "ollama", "llava:latest", 1)).toBeNull();
    expect(fitSize(8000, 8000, "demo", "grapple-demo", 1)).toBeNull();
  });

  it("uses the 3,000 px many-image cap and records the provider and limits in the key", () => {
    expect(fitSize(1920, 1080, "anthropic", "claude-sonnet-4-6", 21)).toEqual({
      width: 1456,
      height: 819,
    });
    expect(imageFitKey("anthropic", "claude-opus-5-5", 1)).toBe(
      `anthropic:2576x4784:${10 * 1024 * 1024}`,
    );
    expect(imageFitKey("openrouter", "acme/vision", 1)).toBe(
      `openrouter:2048:${10 * 1024 * 1024}`,
    );
    expect(imageFitKey("ollama", "llava:latest", 1)).toBeNull();
    expect(IMAGE_FIT.anthropic?.maxBytes).toBe(10 * 1024 * 1024);
    expect(imageMaxBytes("demo")).toBeNull();
  });
});

describe("isAnimatedGif", () => {
  function gif(frames: number): Uint8Array {
    const bytes = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0, 0, 0, 0];
    for (let index = 0; index < frames; index += 1) {
      bytes.push(0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x4c, 0x01, 0);
    }
    bytes.push(0x3b);
    return new Uint8Array(bytes);
  }

  it("tells one-frame and multi-frame GIFs apart", () => {
    expect(isAnimatedGif(gif(1))).toBe(false);
    expect(isAnimatedGif(gif(2))).toBe(true);
    expect(isAnimatedGif(new Uint8Array([1, 2, 3]))).toBe(false);
  });
});
