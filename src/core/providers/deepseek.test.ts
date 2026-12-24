import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEEPSEEK_CHAT_URL } from "../config";
import { memoryPrompt } from "../memory";
import type { LoadedImage, Message } from "../types";
import { buildDeepSeekRequest } from "./deepseek";

function fixture(name: string): string {
  const text = readFileSync(
    new URL(`../../../tests/fixtures/deepseek/${name}`, import.meta.url),
    "utf8",
  );
  return text.endsWith("\n") ? text.slice(0, -1) : text;
}

function message(
  id: string,
  role: Message["role"],
  text: string,
  extra: Partial<Message> = {},
): Message {
  return { id, role, text, createdAt: "2026-12-16T10:00:00.000Z", ...extra };
}

const MEMORY_PROMPT = memoryPrompt([
  "I write in American English.",
  "My defense is in April 2027.",
])!;

const IMAGE: LoadedImage = {
  sha256: "1".repeat(64),
  ext: "png",
  mediaType: "image/png",
  bytes: 8,
  name: "pixel.png",
  width: 1,
  height: 1,
  base64: "iVBORw0KGgo=",
};

function built(input: Parameters<typeof buildDeepSeekRequest>[0]) {
  const result = buildDeepSeekRequest(input);
  if (!result.ok) throw new Error(`expected ok, got ${result.error.message}`);
  return result.request;
}

describe("buildDeepSeekRequest", () => {
  it("matches the plain golden fixture byte for byte", () => {
    const request = built({
      model: "deepseek-flash",
      messages: [message("m1", "user", "Hello")],
    });
    expect(request.url).toBe(DEEPSEEK_CHAT_URL);
    expect(request.headers).toEqual({ "content-type": "application/json" });
    expect(request.body).toBe(fixture("request-plain.json"));
    expect(Object.keys(JSON.parse(request.body) as Record<string, unknown>)).toEqual([
      "model",
      "messages",
      "stream",
      "stream_options",
      "max_tokens",
    ]);
    expect(request.body).not.toContain("thinking");
    expect(request.headers).not.toHaveProperty("authorization");
  });

  it("matches the memory golden fixture byte for byte", () => {
    const request = built({
      model: "deepseek-flash",
      system: MEMORY_PROMPT,
      messages: [message("m1", "user", "Hello")],
    });
    expect(request.body).toBe(fixture("request-memory.json"));
    const body = JSON.parse(request.body) as { messages: Array<{ role: string; content: string }> };
    expect(body.messages[0]).toEqual({ role: "system", content: MEMORY_PROMPT });
  });

  it("matches the image golden fixture for deepseek-flash", () => {
    const request = built({
      model: "deepseek-flash",
      messages: [message("m1", "user", "What is this?", { images: [IMAGE] })],
    });
    expect(request.body).toBe(fixture("request-image.json"));
    const body = JSON.parse(request.body) as { messages: Array<{ content: unknown }> };
    expect(body.messages[0]?.content).toEqual([
      { type: "text", text: "What is this?" },
      { type: "image_url", image_url: { url: `data:image/png;base64,${IMAGE.base64}` } },
    ]);
  });

  it("refuses images on deepseek-v4-pro", () => {
    const result = buildDeepSeekRequest({
      model: "deepseek-v4-pro",
      messages: [message("m1", "user", "What is this?", { images: [IMAGE] })],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("invalid_request");
  });

  it("matches the tools golden fixture and keeps the key order", () => {
    const request = built({
      model: "deepseek-flash",
      messages: [message("m1", "user", "Hi")],
      tools: true,
    });
    expect(request.body).toBe(fixture("request-tools.json"));
    expect(Object.keys(JSON.parse(request.body) as Record<string, unknown>)).toEqual([
      "model",
      "tools",
      "messages",
      "stream",
      "stream_options",
      "max_tokens",
    ]);
    const body = JSON.parse(request.body) as {
      stream_options: { include_usage: boolean };
      tools: Array<{ type: string; function: { name: string } }>;
    };
    expect(body.stream_options).toEqual({ include_usage: true });
    expect(body.tools[0]?.type).toBe("function");
    expect(body.tools[0]?.function.name).toBe("list_files");
  });

  it("sends stored reasoning_content back with tools", () => {
    const request = built({
      model: "deepseek-flash",
      tools: true,
      messages: [
        message("m1", "user", "Read about.md"),
        message("m2", "assistant", "", {
          reasoning: "I should read about.md.",
          rounds: [
            {
              text: "",
              calls: [
                {
                  id: "call_TEST_1",
                  name: "read_file",
                  input: { path: "about.md" },
                  result: { content: "# About", isError: false },
                  state: "done",
                },
              ],
            },
          ],
        }),
      ],
    });
    expect(request.body).toBe(fixture("request-tool-followup.json"));
    const body = JSON.parse(request.body) as {
      messages: Array<Record<string, unknown>>;
      thinking?: unknown;
    };
    expect(body.thinking).toBeUndefined();
    expect(body.messages[1]).toMatchObject({
      role: "assistant",
      content: null,
      reasoning_content: "I should read about.md.",
    });
    expect(body.messages[2]).toEqual({
      role: "tool",
      tool_call_id: "call_TEST_1",
      content: "# About",
    });
  });

  it("tries thinking first with empty reasoning_content when tools are on and an earlier reply has none", () => {
    const request = built({
      model: "deepseek-flash",
      tools: true,
      messages: [
        message("m1", "user", "Hi"),
        message("m2", "assistant", "Hello!"),
        message("m3", "user", "Again"),
      ],
    });
    expect(request.body).toBe(fixture("request-empty-reasoning.json"));
    expect(Object.keys(JSON.parse(request.body) as Record<string, unknown>)).toEqual([
      "model",
      "tools",
      "messages",
      "stream",
      "stream_options",
      "max_tokens",
    ]);
    const body = JSON.parse(request.body) as { messages: Array<Record<string, unknown>> };
    expect(body.messages[1]?.reasoning_content).toBe("");
  });

  it("builds the thinking-off fallback body directly when asked", () => {
    const request = built({
      model: "deepseek-flash",
      tools: true,
      thinkingOff: true,
      messages: [
        message("m1", "user", "Hi"),
        message("m2", "assistant", "Hello!"),
        message("m3", "user", "Again"),
      ],
    });
    expect(request.body).toBe(fixture("request-thinking-off.json"));
    expect(Object.keys(JSON.parse(request.body) as Record<string, unknown>)).toEqual([
      "model",
      "thinking",
      "tools",
      "messages",
      "stream",
      "stream_options",
      "max_tokens",
    ]);
  });

  it("does not send reasoning_content without tools", () => {
    const request = built({
      model: "deepseek-flash",
      messages: [
        message("m1", "user", "Hi"),
        message("m2", "assistant", "Hello!", { reasoning: "Hidden thought." }),
        message("m3", "user", "Again"),
      ],
    });
    expect(request.body).not.toContain("reasoning_content");
    expect(request.body).not.toContain("thinking");
  });

  it("keeps thinking on for a tool request when every assistant reply has reasoning", () => {
    const request = built({
      model: "deepseek-flash",
      tools: true,
      messages: [
        message("m1", "user", "Hi"),
        message("m2", "assistant", "Hello!", { reasoning: "Thinking." }),
        message("m3", "user", "Again"),
      ],
    });
    const body = JSON.parse(request.body) as {
      thinking?: unknown;
      messages: Array<Record<string, unknown>>;
    };
    expect(body.thinking).toBeUndefined();
    expect(body.messages[1]).toEqual({
      role: "assistant",
      content: "Hello!",
      reasoning_content: "Thinking.",
    });
  });

  it("uses an explicit maxTokens when passed", () => {
    const request = built({
      model: "deepseek-flash",
      messages: [message("m1", "user", "Hi")],
      maxTokens: 2048,
    });
    expect((JSON.parse(request.body) as { max_tokens: number }).max_tokens).toBe(2048);
  });
});
