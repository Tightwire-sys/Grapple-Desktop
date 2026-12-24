import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  ANTHROPIC_API_URL,
  ANTHROPIC_VERSION,
  CLAUDE_MAX_OUTPUT_TOKENS,
} from "../config";
import type { Message } from "../types";
import { buildAnthropicRequest, providerHistory } from "./anthropic";

type BuilderInput = Parameters<typeof buildAnthropicRequest>[0];

function message(role: Message["role"], text: string, n: number): Message {
  return { id: `m${n}`, role, text, createdAt: "2026-12-01T00:00:00.000Z" };
}

function user(text: string): Message {
  return message("user", text, 1);
}

function assistant(text: string): Message {
  return message("assistant", text, 2);
}

// Golden files are stored without a trailing newline. The stage allows an
// editor to add one, so drop a single final newline if present.
function golden(name: string): string {
  const text = readFileSync(
    new URL(`../../../tests/fixtures/anthropic/${name}`, import.meta.url),
    "utf8",
  );
  return text.endsWith("\n") ? text.slice(0, -1) : text;
}

function built(input: BuilderInput) {
  const result = buildAnthropicRequest(input);
  if (!result.ok) throw new Error(`expected ok, got ${result.error.message}`);
  return result.request;
}

function expectInvalid(input: BuilderInput): void {
  const result = buildAnthropicRequest(input);
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error("expected an invalid_request result");
  expect(result.error.kind).toBe("invalid_request");
  expect(typeof result.error.message).toBe("string");
  expect(result.error.message.length).toBeGreaterThan(0);
}

const UNICODE_TEXT = '안녕하세요 👋 "quoted" back\\slash\nnew line\ttabbed';

describe("buildAnthropicRequest", () => {
  it("posts to the Anthropic Messages endpoint", () => {
    expect(built({ model: "claude-opus-5-5", messages: [user("Hi")] }).url).toBe(
      ANTHROPIC_API_URL,
    );
  });

  it("sends exactly the two non-secret headers", () => {
    const headers = built({ model: "claude-opus-5-5", messages: [user("Hi")] }).headers;
    expect(Object.keys(headers).sort()).toEqual(["anthropic-version", "content-type"]);
    expect(headers["content-type"]).toBe("application/json");
    expect(headers["anthropic-version"]).toBe(ANTHROPIC_VERSION);
    expect(
      Object.keys(headers).some((name) => name.toLowerCase().includes("api-" + "key")),
      "the request builder must never add a key header; Rust adds it in stage 2",
    ).toBe(false);
  });

  it("emits the body keys in order with stream true", () => {
    const body = built({ model: "claude-opus-5-5", messages: [user("Hi")] }).body;
    const parsed = JSON.parse(body) as {
      model: string;
      max_tokens: number;
      stream: boolean;
      messages: unknown;
    };
    expect(Object.keys(parsed)).toEqual(["model", "max_tokens", "stream", "messages"]);
    expect(parsed.model).toBe("claude-opus-5-5");
    expect(parsed.max_tokens).toBe(CLAUDE_MAX_OUTPUT_TOKENS["claude-opus-5-5"]);
    expect(parsed.stream).toBe(true);
    expect(parsed.messages).toEqual([{ role: "user", content: "Hi" }]);
  });

  it("puts system after stream and before messages", () => {
    const body = built({
      model: "claude-opus-5-5",
      system: "You are terse.",
      messages: [user("Hi")],
    }).body;
    expect(Object.keys(JSON.parse(body))).toEqual([
      "model",
      "max_tokens",
      "stream",
      "system",
      "messages",
    ]);
  });

  it("omits system when it is undefined or empty", () => {
    for (const system of [undefined, ""]) {
      const body = built({ model: "claude-opus-5-5", system, messages: [user("Hi")] }).body;
      expect(Object.keys(JSON.parse(body))).not.toContain("system");
    }
  });

  it("uses an explicit maxTokens", () => {
    const body = built({ model: "claude-opus-5-5", messages: [user("Hi")], maxTokens: 128 })
      .body;
    expect((JSON.parse(body) as { max_tokens: number }).max_tokens).toBe(128);
  });

  it("sends the text unchanged", () => {
    const body = built({ model: "claude-haiku-5-5", messages: [user(UNICODE_TEXT)] }).body;
    const parsed = JSON.parse(body) as { messages: { content: string }[] };
    expect(parsed.messages[0]?.content).toBe(UNICODE_TEXT);
  });

  it("keeps surrounding whitespace, CRLF and repeated spaces", () => {
    const text = "  two  spaces\r\nend  ";
    const body = built({ model: "claude-opus-5-5", messages: [user(text)] }).body;
    const parsed = JSON.parse(body) as { messages: { content: string }[] };
    expect(parsed.messages[0]?.content).toBe(text);
  });

  it("never sends temperature, top_p, top_k or thinking", () => {
    const body = built({
      model: "claude-opus-5-5",
      system: "Be brief.",
      messages: [user("Hi"), assistant("Hello."), user("Again.")],
    }).body;
    for (const banned of ["temperature", "top_p", "top_k", "thinking"]) {
      expect(body).not.toContain(banned);
    }
  });

  it("rejects a model id that is not in ANTHROPIC_MODELS", () => {
    expectInvalid({ model: "claude-opus-5-5-20260101", messages: [user("Hi")] });
  });

  it("rejects empty messages", () => {
    expectInvalid({ model: "claude-opus-5-5", messages: [] });
  });

  it("rejects a first message that is not user", () => {
    expectInvalid({ model: "claude-opus-5-5", messages: [assistant("Hi"), user("Hello")] });
  });

  it("rejects a last message that is assistant (prefill)", () => {
    expectInvalid({
      model: "claude-opus-5-5",
      messages: [user("Hi"), assistant("Hello.")],
    });
  });

  it("never throws on invalid input", () => {
    expect(() => buildAnthropicRequest({ model: "nope", messages: [] })).not.toThrow();
  });
});

describe("buildAnthropicRequest golden files", () => {
  const cases: { file: string; input: BuilderInput }[] = [
    {
      file: "request-basic.json",
      input: { model: "claude-opus-5-5", messages: [user("Hello, Grapple.")] },
    },
    {
      file: "request-system.json",
      input: {
        model: "claude-sonnet-5-5",
        system: "You are terse.",
        maxTokens: 1024,
        messages: [user("Explain SSE in one sentence.")],
      },
    },
    {
      file: "request-multiturn.json",
      input: {
        model: "claude-opus-5-5",
        messages: [
          user("What is an SSE event?"),
          assistant("A named block of text separated by a blank line."),
          user("Give an example."),
        ],
      },
    },
    {
      file: "request-unicode.json",
      input: { model: "claude-haiku-5-5", messages: [user(UNICODE_TEXT)] },
    },
  ];

  for (const testCase of cases) {
    it(`matches ${testCase.file} byte for byte`, () => {
      expect(built(testCase.input).body).toBe(golden(testCase.file));
    });
  }
});

describe("providerHistory", () => {
  it("drops empty assistant placeholders but keeps partial text", () => {
    const messages = [
      user("First"),
      assistant(""),
      user("Second"),
      assistant("Partial"),
      user("Third"),
    ];
    expect(providerHistory(messages).map((message) => message.text)).toEqual([
      "First",
      "Second",
      "Partial",
      "Third",
    ]);
  });
});
