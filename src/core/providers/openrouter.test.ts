import { describe, expect, it } from "vitest";
import { buildOpenRouterRequest } from "./openrouter";
import { OPENROUTER_CHAT_URL } from "../config";
import type { Message } from "../types";

function message(id: string, role: Message["role"], text: string): Message {
  return { id, role, text, createdAt: "2026-12-02T10:00:00.000Z" };
}

describe("buildOpenRouterRequest", () => {
  it("builds the exact bytes for a two-turn chat", () => {
    const built = buildOpenRouterRequest({
      model: "deepseek/deepseek-v4",
      messages: [message("1", "user", "Hi"), message("2", "assistant", "Hello!"), message("3", "user", "Again")],
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;

    expect(built.request.url).toBe(OPENROUTER_CHAT_URL);
    expect(built.request.headers).toEqual({
      "content-type": "application/json",
      "x-openrouter-title": "Grapple",
    });
    expect(built.request.body).toBe(
      '{"model":"deepseek/deepseek-v4","messages":[{"role":"user","content":"Hi"},{"role":"assistant","content":"Hello!"},{"role":"user","content":"Again"}],"stream":true,"max_completion_tokens":16384}',
    );
    expect(built.request.body).not.toContain("max_tokens");
    expect(built.request.body).not.toContain("usage");
    expect(built.request.body).not.toContain("stream_options");
    expect(built.request.headers).not.toHaveProperty("authorization");
  });

  it("drops an empty assistant placeholder and rejects a bad shape", () => {
    const built = buildOpenRouterRequest({
      model: "x-ai/grok-5",
      messages: [
        message("1", "user", "Hi"),
        message("2", "assistant", ""),
        message("3", "user", "Again"),
      ],
    });
    expect(built.ok).toBe(true);
    if (built.ok) {
      const body = JSON.parse(built.request.body) as { messages: Message[] };
      expect(body.messages).toHaveLength(2);
    }

    const invalid = buildOpenRouterRequest({
      model: "x-ai/grok-5",
      messages: [message("1", "assistant", "No user first")],
    });
    expect(invalid.ok).toBe(false);
  });

  it("uses the configured OpenRouter chat URL", () => {
    const built = buildOpenRouterRequest({
      model: "x-ai/grok-5",
      messages: [message("1", "user", "Hi")],
    });
    expect(built.ok && built.request.url).toBe(OPENROUTER_CHAT_URL);
  });
});
