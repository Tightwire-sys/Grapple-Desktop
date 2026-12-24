import { describe, expect, it } from "vitest";
import {
  ANTHROPIC_API_URL,
  ANTHROPIC_MODELS,
  ANTHROPIC_VERSION,
  CHAT_SEND_TOP_GAP_PX,
  DEFAULT_MAX_TOKENS,
  DEMO_CHUNK_DELAY_MS,
  SETTINGS_WRITE_DEBOUNCE_MS,
} from "./config";

describe("config", () => {
  it("lists exactly the SPEC §6 model ids, in order", () => {
    expect(ANTHROPIC_MODELS.map((model) => model.id)).toEqual([
      "claude-opus-5-6",
      "claude-sonnet-5-6",
      "claude-opus-5-5",
      "claude-sonnet-5-5",
      "claude-haiku-5-5",
    ]);
  });

  it("labels the models as SPEC §6 names them", () => {
    expect(ANTHROPIC_MODELS.map((model) => model.label)).toEqual([
      "Claude Opus 5.6",
      "Claude Sonnet 5.6",
      "Claude Opus 5.5",
      "Claude Sonnet 5.5",
      "Claude Haiku 5.5",
    ]);
  });

  it("holds the SPEC §6 endpoint, version and the raised fallback max tokens", () => {
    expect(ANTHROPIC_API_URL).toBe("https://api.anthropic.com/v1/messages");
    expect(ANTHROPIC_VERSION).toBe("2026-10-21");
    expect(DEFAULT_MAX_TOKENS).toBe(16384);
  });

  it("streams the demo slowly enough to see the catch land", () => {
    expect(DEMO_CHUNK_DELAY_MS).toBe(120);
  });

  it("writes a profile's settings after a 300ms debounce", () => {
    expect(SETTINGS_WRITE_DEBOUNCE_MS).toBe(300);
  });

  it("leaves 16px above a newly sent message in the thread", () => {
    expect(CHAT_SEND_TOP_GAP_PX).toBe(16);
  });
});
