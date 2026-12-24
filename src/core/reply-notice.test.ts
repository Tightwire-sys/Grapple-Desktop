import { describe, expect, it } from "vitest";
import { CREDITS_URL } from "./config";
import { replyNotice } from "./reply-notice";

describe("replyNotice", () => {
  it("returns null for cancelled so Stopped stays a quiet line", () => {
    expect(replyNotice("cancelled", "anthropic")).toBeNull();
  });

  it("warns on an incomplete reply with Try again", () => {
    expect(replyNotice("incomplete", "anthropic")).toEqual({
      tone: "warn",
      actions: ["try-again"],
    });
  });

  const settingsKinds: Array<[string, string]> = [
    ["no_key", "anthropic"],
    ["authentication_error", "anthropic"],
    ["openrouter_no_key", "openrouter"],
    ["openrouter_401", "openrouter"],
    ["deepseek_no_key", "deepseek"],
    ["deepseek_401", "deepseek"],
    ["ollama_no_key", "ollama-cloud"],
    ["ollama_401", "ollama-cloud"],
  ];
  for (const [kind, provider] of settingsKinds) {
    it(`sends ${kind} to Settings`, () => {
      expect(replyNotice(kind, provider)).toEqual({
        tone: "error",
        actions: ["open-settings"],
      });
    });
  }

  it("offers Add credits then Try again for OpenRouter's 402", () => {
    expect(replyNotice("openrouter_402", "openrouter")).toEqual({
      tone: "error",
      actions: ["add-credits", "try-again"],
      creditsUrl: CREDITS_URL.openrouter,
    });
    expect(CREDITS_URL.openrouter).toBe("https://openrouter.ai/settings/credits");
  });

  it("offers Add credits then Try again for DeepSeek's 402", () => {
    expect(replyNotice("deepseek_402", "deepseek")).toEqual({
      tone: "error",
      actions: ["add-credits", "try-again"],
      creditsUrl: CREDITS_URL.deepseek,
    });
    expect(CREDITS_URL.deepseek).toBe("https://platform.deepseek.com/top_up");
  });

  const noActionKinds: Array<[string, string]> = [
    ["ollama_404", "ollama"],
    ["ollama_404", "ollama-cloud"],
    ["ollama_401", "ollama"],
    ["host_not_allowed", "anthropic"],
    ["invalid_request", "anthropic"],
    ["deepseek_400", "deepseek"],
    ["deepseek_422", "deepseek"],
  ];
  for (const [kind, provider] of noActionKinds) {
    it(`offers no action for ${kind} on ${provider}`, () => {
      expect(replyNotice(kind, provider)).toEqual({
        tone: "error",
        actions: [],
      });
    });
  }

  for (const kind of [
    "network",
    "timeout",
    "rate_limit_error",
    "overloaded_error",
    "http_500",
    "deepseek_500",
    "something_new",
  ]) {
    it(`offers Try again for ${kind}`, () => {
      expect(replyNotice(kind, "anthropic")).toEqual({
        tone: "error",
        actions: ["try-again"],
      });
    });
  }

  it("sets creditsUrl only with add-credits", () => {
    expect(replyNotice("network", "anthropic")?.creditsUrl).toBeUndefined();
    expect(replyNotice("no_key", "anthropic")?.creditsUrl).toBeUndefined();
    expect(replyNotice("incomplete", "anthropic")?.creditsUrl).toBeUndefined();
  });
});
